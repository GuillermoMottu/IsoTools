import 'dotenv/config'
import express from 'express'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'
import { TOOL_CONTRACTS, bindOrganization, createToolConsumer, organizationConfig } from './services/toolConsumer.js'
import { attachCaller, authConfig, authEnabled, authMode, gateway, requireCaller, requireRole, requireBrowserSession, describeSession, bindActor } from './tool-auth/index.js'
import { createOrganizationVerifier, validOrganizationId } from './tool-auth/organization-token.js'
import { connectToolOrganizationStore } from './services/toolOrganizationStore.js'
import { runComparePlannedVsActualTool, runTrackProjectProgressTool } from './services/compareTrackDemoService.js'
import { rateLimit } from './middleware/rateLimit.js'
import { resolveProjectContext } from './utils/projectContext.js'
import { organizationSettings } from './tool-organization-config.js'

const toolNames = { compare_planned_vs_actual: 'cpa', track_project_progress: 'tpp' }
const purchaseUrl = 'https://orcalabs.mx'

export async function createToolApp (env = process.env, { organizationStore, verifyOrganization, fetcher } = {}) {
  const toolId = env.TOOL_PAGE_ID
  if (!TOOL_CONTRACTS[toolId]) throw new Error('TOOL_PAGE_ID must select compare_planned_vs_actual or track_project_progress')
  const tenantMode = Boolean(authConfig?.organizationResource || verifyOrganization)
  const databaseUrl = organizationSettings(env).database?.value
  if (env.NODE_ENV === 'production' && !tenantMode) throw new Error('LOGTO_API_RESOURCE is required in production')
  if (tenantMode && !organizationStore && !databaseUrl) throw new Error('DATABASE_URL is required for organization access')
  const store = tenantMode ? organizationStore || connectToolOrganizationStore(databaseUrl, toolNames[toolId]) : null
  const verify = tenantMode ? verifyOrganization || createOrganizationVerifier(authConfig) : null
  const enabled = env.TOOL_CONSUMER_ENABLED === 'true'
  const consumer = await createToolConsumer({
    toolId,
    apiUrl: env.ISOTOOLS_API_URL || 'https://api-events.orcalabs.mx/api/v1',
    apiKey: env.ISOTOOLS_API_KEY,
    stateDir: env.TOOL_STATE_DIR || '.tool-state',
    businessConfigFile: env.TOOL_BUSINESS_CONFIG_FILE,
    initialCursor: env.TOOL_INITIAL_CURSOR,
    organizationStore: store,
    fetcher
  })
  const app = express()
  app.set('trust proxy', 1)
  app.use(express.json({ limit: '1mb', inflate: false }))
  app.get('/health', (req, res) => res.json({ status: 'ok', service: 'isotools-tool', tool: toolId, auth: authMode, build_sha: env.TOOL_BUILD_SHA || null }))
  app.get('/ready', (req, res) => {
    const status = enabled ? consumer.readiness() : { status: 'not_ready', reason: 'consumer_disabled' }
    res.status(status.status === 'ready' ? 200 : 503).json(status)
  })
  app.use(attachCaller)
  app.get('/auth/me', (req, res) => {
    res.set('cache-control', 'no-store')
    if (tenantMode && !validOrganizationId(req.session?.organizationId)) return res.status(401).json({ error: 'organization_required' })
    const accessToken = tenantMode ? gateway.browserAccessToken(req) : undefined
    if (tenantMode && !accessToken) return res.status(401).json({ error: 'authentication_required' })
    return res.status(req.caller || !authEnabled ? 200 : 401).json({ ...describeSession(req), access_token: accessToken })
  })
  if (authEnabled) {
    for (const route of ['login', 'callback', 'logout']) app.get(`/auth/${route}`, (req, res) => gateway.handleRoute(req, res, route))
  }
  async function requireOrganizationAccess (req, res, next) {
    if (!tenantMode) return requireCaller(req, res, next)
    res.set('cache-control', 'no-store')
    const token = /^Bearer ([^\s,]+)$/i.exec(req.get('authorization') || '')?.[1]
    if (!token) return res.status(401).json({ error: 'organization_token_required' })
    let identity
    try { identity = await verify(token) } catch { return res.status(401).json({ error: 'invalid_organization_token' }) }
    if (!await store.subscribed(identity.organizationId)) return res.status(403).json({ error: 'subscription_required', purchase_url: purchaseUrl })
    req.caller = { ...identity, kind: 'user', role: identity.roles[0] || null }
    next()
  }

  const history = req => tenantMode ? store.history(req.caller.organizationId) : consumer.snapshot()
  app.get(toolId === 'compare_planned_vs_actual' ? '/api/analyses' : '/api/records', requireOrganizationAccess, requireRole('OperationsManager', 'Auditor'), async (req, res) => res.set('cache-control', 'no-store').json((await history(req)).records))
  app.get('/api/tool/status', requireOrganizationAccess, requireRole('OperationsManager', 'Auditor'), async (req, res) => res.set('cache-control', 'no-store').json(await history(req)))
  app.post(`/api/tool/${toolId}/run`, requireOrganizationAccess, requireRole('OperationsManager'), rateLimit(), async (req, res) => {
    // This endpoint evaluates only; automatic publication belongs to the consumer.
    if (!req.body || !Object.hasOwn(req.body, 'input') || !req.body.input || typeof req.body.input !== 'object' || Array.isArray(req.body.input)) return res.status(400).json({ error: 'explicit_input_required' })
    const inputWithTenant = tenantMode ? bindOrganization(req.body.input, req.caller.organizationId) : req.body.input
    const command = bindActor(req.caller, { input: inputWithTenant, actor: { subject: null, role: null } }, { 'actor.subject': 'subject', 'actor.role': 'role' })
    console.log(JSON.stringify({ tool: toolId, action: 'evaluation_requested', caller_kind: req.caller.kind, actor: command.actor }))
    const stored = await history(req)
    const id = command.input.analysis_id
    if (toolId === 'compare_planned_vs_actual' && stored.evaluations[id]?.status === 'sin_meta' && isDeepStrictEqual(stored.records[id], command.input)) {
      return res.json({ status: 'ok', tool: toolId, input: stored.records[id], result: { ...stored.evaluations[id], audit: { ...stored.evaluations[id].audit, evaluated_by: command.actor } }, emitted_event: null, validation: [] })
    }
    const run = toolId === 'compare_planned_vs_actual' ? runComparePlannedVsActualTool : runTrackProjectProgressTool
    const fileConfig = toolId === 'track_project_progress' && env.TOOL_BUSINESS_CONFIG_FILE ? JSON.parse(await readFile(env.TOOL_BUSINESS_CONFIG_FILE, 'utf8')) : {}
    const config = tenantMode ? organizationConfig(fileConfig, req.caller.organizationId) : fileConfig
    const input = toolId === 'track_project_progress' ? resolveProjectContext(command.input, { projects: stored.records, ...config }) : command.input
    const evaluation = run({ input })
    evaluation.result.audit = { ...evaluation.result.audit, evaluated_by: command.actor }
    res.status(evaluation.result.status === 'not_calculable' ? 400 : 200).json(evaluation)
  })
  app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }))
  const dist = path.resolve(env.WEB_DIST_DIR || 'demo-frontend/dist')
  if (existsSync(path.join(dist, 'index.html'))) {
    async function requireBrowserAccess (req, res, next) {
      if (!tenantMode) return requireBrowserSession(req, res, next)
      res.set('cache-control', 'no-store')
      if (!validOrganizationId(req.session?.organizationId)) return gateway.challenge(req, res)
      if (!await store.subscribed(req.session.organizationId)) {
        return res.status(403).type('html').send(`<!doctype html><html lang="es"><meta charset="utf-8"><title>Suscripción requerida</title><h1>Suscripción requerida</h1><p>Tu empresa necesita una suscripción activa para usar esta herramienta.</p><a href="${purchaseUrl}">Contratar herramienta</a></html>`)
      }
      next()
    }
    // Vite puts public build assets in /assets. Every shell path passes the gate.
    if (tenantMode) app.use('/assets', express.static(path.join(dist, 'assets'), { index: false }))
    else {
      app.use((req, res, next) => decodeURIComponent(req.path).toLowerCase().endsWith('.html') ? requireBrowserAccess(req, res, next) : next())
      app.use(express.static(dist, { index: false }))
    }
    app.get(/.*/, requireBrowserAccess, (req, res) => res.set('cache-control', 'no-store').sendFile(path.join(dist, 'index.html')))
  }
  app.use((error, req, res, next) => {
    const errors = { 400: 'invalid_json', 413: 'payload_too_large', 415: 'unsupported_content_encoding' }
    const status = Object.hasOwn(errors, error.status) ? error.status : 500
    res.status(status).json({ error: errors[status] || 'tool_request_failed' })
  })
  let stopped = false
  let timer
  async function poll () {
    await consumer.tick()
    if (!stopped) timer = setTimeout(poll, consumer.readiness().retry_after_ms || 10000)
  }
  if (enabled) void poll()
  return { app, consumer, stop: () => { stopped = true; clearTimeout(timer); return store?.close?.() } }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { app, stop } = await createToolApp()
  const server = app.listen(Number(process.env.PORT || 3000), () => console.log(`[tool] ${process.env.TOOL_PAGE_ID} listening; auth=${authMode}`))
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stop(); server.close() })
}
