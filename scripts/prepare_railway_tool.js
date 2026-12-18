import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { railwayJson, inspectConnection, inspectConfiguration } from './inspect_railway_tool.js'
import { organizationSettings } from '../src/tool-organization-config.js'

const COOKIES = { compare_planned_vs_actual: 'cpa_session', track_project_progress: 'tpp_session' }
const ORCA_SERVICES = { compare_planned_vs_actual: 'compare-planned-vs-actual', track_project_progress: 'track-project-progress' }
const ORCA_ISSUER = 'https://pfwk8f.logto.app/oidc'
const ORCA_RESOURCE = 'https://orcalabs.mx'
const ORCA_DATABASE = '${{Postgres.DATABASE_URL}}'

export function configureOrcaOrganization (variables, toolId, service, cli = railwayJson) {
  if (ORCA_SERVICES[toolId] !== service || variables.RAILWAY_SERVICE_NAME !== service ||
      variables.RAILWAY_PROJECT_NAME !== 'noble-surprise') throw new Error('unexpected_organization_config_target')
  if (Object.hasOwn(variables, 'TOOL_DATABASE_URL') && (variables.TOOL_DATABASE_URL === null || variables.TOOL_DATABASE_URL?.trim())) {
    throw new Error('existing_tool_database_requires_review')
  }
  const assignments = { OIDC_ISSUER: ORCA_ISSUER, LOGTO_API_RESOURCE: ORCA_RESOURCE, DATABASE_URL: ORCA_DATABASE }
  const changed = Object.entries(assignments).filter(([name, value]) => variables[name] !== value)
  if (changed.length) cli(['variable', 'set', '--service', service, '--skip-deploys', '--json', ...changed.map(([name, value]) => `${name}=${value}`)])
  return changed.map(([name]) => name)
}

export function missingRuntimeSecrets (variables, supplied) {
  const missing = {}
  for (const name of ['SESSION_SECRET', 'TOOL_API_KEY']) {
    const value = supplied[name]?.trim()
    const existing = variables[name] === null || Boolean(variables[name]?.trim())
    if (existing) {
      if (name === 'TOOL_API_KEY' && value && variables[name]?.trim() !== value) throw new Error('existing_tool_key_requires_review')
      continue
    }
    if (!value) continue
    if (value.length < 32 || /[\r\n\0]/.test(value)) throw new Error('invalid_supplied_runtime_secret')
    missing[name] = value
  }
  return missing
}

export function requireOrganizationSettings (variables) {
  const { resource, database } = organizationSettings(variables)
  if (!resource?.value?.startsWith('https://')) throw new Error('missing_logto_audience')
  if (!database) throw new Error('missing_database_url')
}

export function configureRuntimeSecrets (variables, service, missing, cli = railwayJson) {
  for (const [name, value] of Object.entries(missing)) {
    cli(['variable', 'set', '--service', service, '--skip-deploys', '--json', name, '--stdin'], value)
    variables[name] = value
  }
  return Object.keys(missing)
}

export function consumerActivationReady (registry, toolId, connection) {
  const entry = registry.tools?.find(tool => tool.id === toolId)
  return connection.central_api_key_works === true && Boolean(connection.health_url) &&
    entry?.kind === 'federated' && entry.url === new URL(connection.health_url).origin &&
    entry.healthUrl === connection.health_url && entry.health?.state === 'up'
}

export async function configureCentralKey (variables, toolId, service, suppliedKey, cli = railwayJson, fetcher = fetch) {
  if (!suppliedKey) return { supplied: false, changed: false }
  if (variables.ISOTOOLS_API_KEY === null) throw new Error('sealed_central_key_requires_review')
  const key = suppliedKey.trim()
  const verification = await inspectConnection({ ...variables, ISOTOOLS_API_KEY: key }, toolId, '', fetcher)
  if (!verification.central_api_key_works) throw new Error('supplied_central_key_rejected')
  const changed = variables.ISOTOOLS_API_KEY !== key
  if (changed) cli(['variable', 'set', '--service', service, '--skip-deploys', '--json', 'ISOTOOLS_API_KEY', '--stdin'], key)
  variables.ISOTOOLS_API_KEY = key
  return { supplied: true, changed }
}

export function runtimePlan (toolId, service, variables, volumeList) {
  if (!COOKIES[toolId] || !service || !Array.isArray(volumeList.volumes)) throw new Error('invalid_runtime_configuration')
  const configuration = inspectConfiguration(variables, toolId)
  if (!configuration.sso_configured || !configuration.redirect_uri_matches) throw new Error('sso_configuration_incomplete')
  const volumes = volumeList.volumes.filter(volume => volume.serviceName === service && !volume.deletedAt)
  if (volumes.length > 1 || volumes.some(volume => volume.isPendingDeletion)) throw new Error('existing_volume_requires_review')
  const mount = volumes[0]?.mountPath || '/data'
  const validPath = value => typeof value === 'string' && value.startsWith('/') && value !== '/' && !/[\r\n\0]/.test(value) && path.posix.normalize(value) === value
  if (!validPath(mount)) throw new Error('invalid_volume_mount')
  const volumeServiceId = variables.RAILWAY_SERVICE_ID
  if (volumes.length === 0 && !/^[a-f0-9-]{36}$/i.test(volumeServiceId || '')) throw new Error('missing_volume_service_id')
  const previousDirectory = variables.TOOL_STATE_DIR
  const stateDirectory = validPath(previousDirectory) && (previousDirectory === mount || previousDirectory.startsWith(`${mount}/`)) ? previousDirectory : mount
  if (variables.TOOL_CONSUMER_ENABLED === 'true' && previousDirectory && previousDirectory !== stateDirectory) throw new Error('existing_state_directory_requires_review')
  return {
    createVolume: volumes.length === 0,
    volumeServiceId,
    assignments: [
      'ISOTOOLS_API_URL=https://api-events.orcalabs.mx/api/v1',
      `TOOL_PAGE_ID=${toolId}`,
      `TOOL_STATE_DIR=${stateDirectory}`,
      `SESSION_COOKIE_NAME=${COOKIES[toolId]}`,
      ...(variables.TOOL_CONSUMER_ENABLED === 'true' ? [] : ['TOOL_CONSUMER_ENABLED=false'])
    ]
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await prepare()
}

async function prepare () {
  let stage = 'configuration'
  try {
    const service = process.env.RAILWAY_SERVICE
    const toolId = process.env.TOOL_PAGE_ID
    if (!process.env.RAILWAY_TOKEN) throw new Error('missing_railway_token')
    if (!/^[a-f0-9]{40}$/.test(process.env.GITHUB_SHA || '')) throw new Error('missing_build_revision')
    stage = 'read_variables'
    const variables = railwayJson(['variable', 'list', '--service', service, '--json'])
    if (process.argv.includes('--configure-organization')) {
      stage = 'configure_organization'
      const configured = configureOrcaOrganization(variables, toolId, service)
      console.log(JSON.stringify({ tool: toolId, organization_variables_configured: true, updated_variable_names: configured }))
      return
    }
    requireOrganizationSettings(variables)
    stage = 'read_volumes'
    const volumeList = railwayJson(['volume', '--service', service, 'list', '--json'])
    const missing = missingRuntimeSecrets(variables, process.env)
    // Validate the complete configuration before writing any supplied secret.
    const plan = runtimePlan(toolId, service, { ...variables, ...missing }, volumeList)
    stage = 'configure_central_key'
    const keyResult = await configureCentralKey(variables, toolId, service, process.env.ISOTOOLS_API_KEY)
    const activate = process.env.ACTIVATE_CONSUMER === 'true'
    if (variables.TOOL_CONSUMER_ENABLED === 'true' || activate) {
      const connection = await inspectConnection(variables, toolId, process.env.HEALTH_URL)
      if (!connection.central_api_key_works) throw new Error('active_consumer_requires_valid_central_key')
      if (activate) {
        stage = 'verify_central_registration'
        const response = await fetch('https://api-events.orcalabs.mx/api/v1/console/tools', { redirect: 'error', signal: AbortSignal.timeout(15000) })
        if (!response.ok || !consumerActivationReady(await response.json(), toolId, connection)) throw new Error('consumer_registration_not_ready')
        plan.assignments = plan.assignments.filter(value => !value.startsWith('TOOL_CONSUMER_ENABLED='))
        plan.assignments.push('TOOL_CONSUMER_ENABLED=true')
      }
    }
    stage = 'configure_runtime_secrets'
    const configuredSecrets = configureRuntimeSecrets(variables, service, missing)
    stage = 'create_volume'
    // Volume creation in CLI 5.67.1 requires an ID; variable commands accept names.
    if (plan.createVolume) railwayJson(['volume', '--service', plan.volumeServiceId, 'add', '--mount-path', '/data', '--json'])
    stage = 'set_variables'
    railwayJson(['variable', 'set', '--service', service, '--skip-deploys', '--json', ...plan.assignments, `TOOL_BUILD_SHA=${process.env.GITHUB_SHA}`])
    console.log(JSON.stringify({ tool: toolId, runtime_variables_configured: true, configured_secret_names: configuredSecrets, volume_created: plan.createVolume, existing_volume_preserved: !plan.createVolume, active_consumer_preserved: variables.TOOL_CONSUMER_ENABLED === 'true', consumer_activation_requested: activate, supplied_central_key_verified: keyResult.supplied, central_key_changed: keyResult.changed }))
  } catch (error) {
    // CLI stdout/stderr may contain credentials. Report only known local failure codes.
    const safe = ['invalid_runtime_configuration', 'sso_configuration_incomplete', 'existing_volume_requires_review', 'existing_state_directory_requires_review', 'invalid_volume_mount', 'missing_railway_token', 'missing_build_revision', 'missing_volume_service_id', 'sealed_central_key_requires_review', 'supplied_central_key_rejected', 'active_consumer_requires_valid_central_key', 'existing_tool_key_requires_review', 'invalid_supplied_runtime_secret', 'missing_logto_audience', 'missing_database_url', 'unexpected_organization_config_target', 'existing_tool_database_requires_review'].includes(error.message) ? error.message : 'runtime_preparation_failed'
    console.error(JSON.stringify({ stage, error: error.message === 'consumer_registration_not_ready' ? error.message : safe }))
    process.exitCode = 1
  }
}
