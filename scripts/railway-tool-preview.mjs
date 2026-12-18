import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const tools = {
  compare_planned_vs_actual: { serviceName: 'compare-planned-vs-actual', config: 'cpa/railway.ts', domain: 'cpa.orcalabs.mx' },
  track_project_progress: { serviceName: 'track-project-progress', config: 'tpp/railway.ts', domain: 'tpp.orcalabs.mx' }
}
const activeDeployments = new Set(['BUILDING', 'DEPLOYING', 'INITIALIZING', 'NEEDS_APPROVAL', 'QUEUED', 'REMOVING', 'WAITING'])
const configDirectory = new URL('../.railway/', import.meta.url)
const defaults = {
  build: { buildEnvironment: 'V3', buildCommand: '', watchPatterns: [] },
  deploy: { ipv6EgressEnabled: false, restartPolicyMaxRetries: 10, runtime: 'V2', sleepApplication: false, useLegacyStacker: false }
}

function normalizedSettings (part, input) {
  const settings = { ...input }
  for (const [key, value] of Object.entries(defaults[part])) {
    if (isDeepStrictEqual(settings[key], value)) delete settings[key]
  }
  if (part === 'build') {
    for (const key of Object.keys(settings)) {
      if (settings[key] === null) delete settings[key]
    }
  } else if (settings.multiRegionConfig) {
    settings.multiRegionConfig = Object.fromEntries(Object.entries(settings.multiRegionConfig).map(([region, config]) => {
      if (config?.stackerAssignment !== null) return [region, config]
      const { stackerAssignment, ...rest } = config
      return [region, rest]
    }))
  }
  return settings
}

export function validatePlan (plan, saved, target, toolId) {
  const serviceAddress = `service.${target.serviceName}`
  const volumeAddress = `volume.${target.volume.name}`
  const set = saved.changeSet
  if (plan.ok !== true || saved.kind !== 'railway.config.plan' || saved.destructive !== false ||
      saved.environmentId !== target.environmentId || plan.currentEnvironment?.environmentId !== target.environmentId ||
      set?.partial !== target.serviceName || !Array.isArray(set.declared) ||
      !isDeepStrictEqual([...set.declared].sort(), [serviceAddress, volumeAddress]) || !Array.isArray(set.changes)) {
    throw new Error('Railway no devolvió un plan no destructivo para la parte esperada')
  }
  const resources = plan.desiredGraph?.resources
  const service = resources?.find(resource => resource.type === 'service' && resource.address === serviceAddress)
  const storage = resources?.find(resource => resource.type === 'volume' && resource.address === volumeAddress)
  const mounts = Object.values(service?.volumeAttachments ?? {})
  if (resources?.length !== 2 || !service || storage?.config?.sizeMB !== target.volume.sizeMB ||
      storage.config.region !== target.volume.region || mounts.length !== 1 || mounts[0].volume !== volumeAddress ||
      mounts[0].mountPath !== target.volume.mountPath) {
    throw new Error('El grafo no conserva exactamente el servicio y su volumen montado')
  }

  const expected = {
    build: { builder: 'DOCKERFILE', dockerfilePath: `Docker/${toolId}.Dockerfile` },
    deploy: { startCommand: 'node src/tool-server.js', healthcheckPath: '/health', healthcheckTimeout: 30, restartPolicyType: 'ON_FAILURE' }
  }
  for (const change of set.changes) {
    const { kind, address, field, before, after, severity } = change
    if (kind !== 'resource.update' || address !== serviceAddress || severity !== 'safe' || !Object.hasOwn(expected, field) ||
        !after || typeof after !== 'object' || Array.isArray(after) ||
        (before != null && (typeof before !== 'object' || Array.isArray(before)))) {
      throw new Error('El plan contiene una operación fuera de los ajustes autorizados del servicio')
    }
    const previous = normalizedSettings(field, before)
    const next = normalizedSettings(field, after)
    for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
      if (isDeepStrictEqual(previous[key], next[key])) continue
      if (!Object.hasOwn(expected[field], key) || next[key] !== expected[field][key]) {
        const known = ['multiRegionConfig', 'numReplicas', 'limitOverride', 'requiredMountPath', 'preDeployCommand', 'cronSchedule']
        const name = known.includes(key) ? `${field}.${key}` : field
        throw new Error(`El plan cambiaría un ajuste no previsto de ${name}`)
      }
    }
  }
  return set.changes.length
}

async function railwayQuery (query, variables) {
  const token = process.env.RAILWAY_TOKEN
  if (!token) throw new Error('Falta el secreto de Railway para esta tool')
  const response = await fetch('https://backboard.railway.com/graphql/v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Project-Access-Token': token },
    body: JSON.stringify({ query, variables }),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000)
  }).catch(() => null)
  if (!response?.ok) throw new Error('No se pudo consultar el entorno de Railway')
  const { data, errors } = await response.json()
  if (!data || errors?.length) throw new Error('Railway rechazó la consulta de inventario')
  return data
}

function nodes (connection) {
  if (connection?.pageInfo?.hasNextPage !== false || !Array.isArray(connection.edges)) {
    throw new Error('No se pudo verificar el inventario completo del entorno')
  }
  return connection.edges.map(edge => edge.node)
}

async function verifiedTarget ({ serviceName, domain }, requirePublicDomain) {
  const { projectToken } = await railwayQuery('query { projectToken { projectId environmentId } }')
  if (!projectToken?.projectId || !projectToken.environmentId) throw new Error('El token no identifica un entorno')
  const { project, environment } = await railwayQuery(`query ($projectId: String!, $environmentId: String!) {
    project(id: $projectId) { name }
    environment(id: $environmentId, projectId: $projectId) {
      config(decryptVariables: false)
      serviceInstances(first: 100) {
        pageInfo { hasNextPage }
        edges { node { serviceId serviceName railwayConfigFile domains { customDomains { domain } } } }
      }
      volumeInstances(first: 100) {
        pageInfo { hasNextPage }
        edges { node { serviceId deletedAt isPendingDeletion mountPath sizeMB volume { id name } } }
      }
    }
  }`, projectToken)
  const services = nodes(environment?.serviceInstances).filter(service => service.serviceName === serviceName)
  if (!project?.name || services.length !== 1) throw new Error('El entorno no identifica de forma única la tool esperada')

  const [service] = services
  if (requirePublicDomain && !service.domains?.customDomains?.some(record => record.domain === domain)) {
    throw new Error('El token no apunta al servicio asociado al dominio público esperado')
  }
  const volumes = nodes(environment.volumeInstances).filter(volume => volume.serviceId === service.serviceId && !volume.deletedAt)
  if (volumes.length !== 1 || volumes[0].isPendingDeletion) {
    throw new Error('La tool no tiene un único volumen activo y estable que se pueda preservar')
  }
  const [existing] = volumes
  const config = typeof environment.config === 'string' ? JSON.parse(environment.config) : environment.config
  const region = config?.volumes?.[existing.volume?.id]?.region
  const { mountPath, sizeMB } = existing
  if (!existing.volume?.name || typeof region !== 'string' || !region || !Number.isFinite(sizeMB) || sizeMB <= 0 ||
      typeof mountPath !== 'string' || !mountPath.startsWith('/') || mountPath === '/') {
    throw new Error('No se identificaron el nombre, la región, el tamaño y el montaje del volumen activo')
  }
  console.log('Volumen activo identificado para conservar su configuración.')
  if (service.railwayConfigFile?.trim()) {
    throw new Error('Railway mantiene una ruta de Config as Code en esta tool. El plan IaC requiere retirar esa ruta en el servicio.')
  }
  return { ...projectToken, projectName: project.name, serviceName, serviceId: service.serviceId,
    volume: { name: existing.volume.name, region, sizeMB, mountPath } }
}

async function waitForIdleEnvironment (target) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const data = await railwayQuery(`query ($projectId: String!, $environmentId: String!) {
      environmentStagedChanges(environmentId: $environmentId) { status patch(decryptVariables: false) }
      environment(id: $environmentId, projectId: $projectId) {
        configEtag
        serviceInstances(first: 100) {
          pageInfo { hasNextPage }
          edges { node { latestDeployment { status } activeDeployments { status } } }
        }
      }
    }`, { projectId: target.projectId, environmentId: target.environmentId })
    const staged = data.environmentStagedChanges
    const patch = typeof staged?.patch === 'string' ? JSON.parse(staged.patch) : staged?.patch
    if (staged?.status === 'APPLYING' || (staged?.status === 'STAGED' && patch && Object.keys(patch).length)) {
      throw new Error('Hay cambios pendientes en el entorno compartido. Aplicación detenida.')
    }
    if (!data.environment?.configEtag || !['STAGED', 'COMMITTED'].includes(staged?.status)) {
      throw new Error('No se pudo confirmar el estado de cambios pendientes del entorno')
    }
    const busy = nodes(data.environment.serviceInstances).some(service =>
      [service.latestDeployment, ...service.activeDeployments].some(deployment => activeDeployments.has(deployment?.status)))
    if (!busy) return data.environment.configEtag
    if (attempt === 0) console.log('Hay un despliegue en curso en el entorno. Esperando antes de continuar.')
    if (attempt < 29) await delay(10_000)
  }
  throw new Error('El entorno sigue desplegando. Aplicación detenida.')
}

function applyVerifiedPlan (cli, target, privatePlan, count) {
  let output
  try {
    output = execFileSync(cli, ['config', 'apply', '--project', target.projectId, '--environment', target.environmentId,
      '--plan', privatePlan, '--yes', '--json'], {
      cwd: configDirectory, stdio: ['ignore', 'pipe', 'pipe'], timeout: 180_000, maxBuffer: 16 * 1024 * 1024
    })
  } catch (error) {
    const diagnostic = `${error.stderr ?? ''}\n${error.stdout ?? ''}`
    if (/unauthori[sz]ed|forbidden|permission|not allowed|admin access/i.test(diagnostic)) {
      throw new Error('Railway rechazó el permiso para aplicar el plan de esta tool')
    }
    if (/environment changed since|stale.*environment|etag.*(?:changed|mismatch)/i.test(diagnostic)) {
      throw new Error('El entorno cambió desde la vista previa. Railway rechazó el plan fijado.')
    }
    throw new Error('Railway no confirmó el resultado de la aplicación. Verificar el estado antes de reintentar.')
  }
  const applied = JSON.parse(output)
  if (applied.status === 'staged') throw new Error('Railway dejó el cambio en borrador en el entorno compartido')
  if (applied.status !== 'applied' && !(applied.status === 'noop' && count === 0)) {
    throw new Error('Railway no confirmó que todos los cambios se hayan aplicado')
  }
  console.log(applied.status === 'applied' ? 'Railway aceptó y aplicó el plan fijado.' : 'Railway confirmó que el plan no tenía cambios por aplicar.')
  return applied.deploymentId
}

export function deploymentForHealth (service, deploymentId) {
  const deployments = [service.latestDeployment, ...service.activeDeployments]
  // An IaC operation can return a deployment ID not exposed by the service instance.
  return deployments.find(candidate => deploymentId && candidate?.id === deploymentId) ?? service.latestDeployment
}

async function verifyHealth (toolId, domain, target, deploymentId) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const { environment } = await railwayQuery(`query ($projectId: String!, $environmentId: String!) {
      environment(id: $environmentId, projectId: $projectId) {
        serviceInstances(first: 100) {
          pageInfo { hasNextPage }
          edges { node { serviceId latestDeployment { id status } activeDeployments { id status } } }
        }
      }
    }`, { projectId: target.projectId, environmentId: target.environmentId })
    const service = nodes(environment?.serviceInstances).find(service => service.serviceId === target.serviceId)
    if (!service) throw new Error('No se pudo localizar el servicio autorizado para verificar el despliegue')
    const deployment = deploymentForHealth(service, deploymentId)
    if (deployment && !activeDeployments.has(deployment.status) && deployment.status !== 'SUCCESS') {
      throw new Error('Railway no dejó el despliegue de la tool en estado exitoso')
    }
    if (deployment?.status !== 'SUCCESS' || service.activeDeployments.some(item => activeDeployments.has(item.status))) {
      if (attempt < 29) await delay(10_000)
      continue
    }
    const response = await fetch(`https://${domain}/health`, { redirect: 'error', signal: AbortSignal.timeout(5000) }).catch(() => null)
    const body = response?.status === 200 ? await response.json().catch(() => null) : null
    if (body?.tool === toolId) {
      console.log(`${domain}/health: HTTP 200, identidad de la tool verificada.`)
      return
    }
    if (attempt < 29) await delay(10_000)
  }
  throw new Error('No se confirmó el despliegue exitoso y HTTP 200 de la tool antes de terminar la espera')
}

async function preview (toolId, operation = 'plan') {
  const tool = Object.hasOwn(tools, toolId) && tools[toolId]
  const cli = process.env.TOOL_RAILWAY_CLI
  if (!tool || !cli || !['apply', 'plan', 'preflight'].includes(operation)) throw new Error('Falta seleccionar una operación para CPA o TPP y el CLI fijado')
  const target = await verifiedTarget(tool, operation !== 'plan')
  if (operation === 'preflight') await waitForIdleEnvironment(target)
  const directory = mkdtempSync(join(tmpdir(), 'railway-tool-preview-'))
  try {
    const privatePlan = join(directory, 'plan.json')
    const file = fileURLToPath(new URL(tool.config, configDirectory))
    let output
    try {
      output = execFileSync(cli, ['config', 'plan', '--project', target.projectId, '--environment', target.environmentId,
        '--file', file, '--json', '--out', privatePlan], {
        cwd: configDirectory,
        // The SDK uses `_` to check the version of the binary that invoked it.
        env: { ...process.env, _: cli, TOOL_RAILWAY_TARGET: JSON.stringify(target) },
        stdio: ['ignore', 'pipe', 'pipe'], timeout: 240_000, maxBuffer: 16 * 1024 * 1024
      })
    } catch (error) {
      const diagnostic = `${error.stderr ?? ''}\n${error.stdout ?? ''}`
      if (/already managed by|config file path|migrate cutover/i.test(diagnostic)) {
        throw new Error('Railway bloqueó el plan por una ruta de Config as Code activa')
      }
      if (/already owned|declared.*owned|partial.*ownership/i.test(diagnostic)) throw new Error('Railway detectó un conflicto de propiedad de la parte')
      if (/failed to .*evaluate|requires Railway CLI|Missing verified Railway target/i.test(diagnostic)) throw new Error('El CLI no pudo evaluar el archivo IaC para el entorno verificado')
      throw new Error('Railway no pudo completar la vista previa de solo lectura')
    }
    const saved = JSON.parse(readFileSync(privatePlan, 'utf8'))
    const count = validatePlan(JSON.parse(output), saved, target, toolId)
    console.log(`${toolId} · Actualizaciones del servicio: ${count}. Borrados: 0. Cambios de volumen: 0. Otros servicios afectados: 0.`)
    if (operation === 'apply') {
      if (await waitForIdleEnvironment(target) !== saved.configEtag) {
        throw new Error('El entorno cambió después de generar el plan. Aplicación detenida.')
      }
      let deploymentId
      if (count || saved.claim) deploymentId = applyVerifiedPlan(cli, target, privatePlan, count)
      else console.log('El plan ya está aplicado. No hay cambios ni propiedad pendientes.')
      await verifyHealth(toolId, tool.domain, target, deploymentId)
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    await preview(process.argv[2], process.argv[3])
  } catch (error) {
    console.error(error instanceof SyntaxError || error instanceof TypeError ? 'Railway devolvió un formato inesperado' : error.message)
    process.exitCode = 1
  }
}
