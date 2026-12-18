import assert from 'node:assert/strict'
import { runtimePlan, configureCentralKey, consumerActivationReady, missingRuntimeSecrets, configureRuntimeSecrets, requireOrganizationSettings, configureOrcaOrganization } from './prepare_railway_tool.js'
import { deploymentConfigurationReady, stateDirectoryIsPersistent } from './inspect_railway_tool.js'
import { deploymentIsCurrent } from './wait_tool_deployment.js'

const tool = 'compare_planned_vs_actual'
const resource = 'https://cpa.fixture.invalid/api'
assert.throws(() => requireOrganizationSettings({}), /missing_logto_audience/)
assert.throws(() => requireOrganizationSettings({ LOGTO_AUDIENCE: resource, DATABASE_URL: ' ' }), /missing_database_url/)
assert.doesNotThrow(() => requireOrganizationSettings({ LOGTO_AUDIENCE: resource, DATABASE_URL: null }), 'presence of sealed PostgreSQL secret is enough for the configuration check')
assert.doesNotThrow(() => requireOrganizationSettings({ LOGTO_TOOL_RESOURCE: resource, TOOL_DATABASE_URL: 'postgres://fixture/db' }))
const activationConnection = { central_api_key_works: true, health_url: 'https://cpa.orcalabs.mx/health' }
const registered = { id: tool, kind: 'federated', url: 'https://cpa.orcalabs.mx', healthUrl: activationConnection.health_url, health: { state: 'up' } }
assert.equal(consumerActivationReady({ tools: [registered] }, tool, activationConnection), true)
assert.equal(consumerActivationReady({ tools: [] }, tool, activationConnection), false)
assert.equal(consumerActivationReady({ tools: [{ ...registered, url: null }] }, tool, activationConnection), false)
assert.equal(consumerActivationReady({ tools: [{ ...registered, kind: 'native' }] }, tool, activationConnection), false)
assert.equal(consumerActivationReady({ tools: [{ ...registered, health: { state: 'down' } }] }, tool, activationConnection), false)
assert.equal(consumerActivationReady({ tools: [registered] }, tool, { ...activationConnection, central_api_key_works: false }), false)
const service = 'compare-planned-vs-actual'
const target = { RAILWAY_PROJECT_NAME: 'noble-surprise', RAILWAY_SERVICE_NAME: service }
const organizationWrites = []
const variableSet = args => organizationWrites.push(args)
assert.throws(() => configureOrcaOrganization({ ...target, RAILWAY_PROJECT_NAME: 'another-project' }, tool, service, variableSet), /unexpected_organization_config_target/)
assert.throws(() => configureOrcaOrganization({ ...target, TOOL_DATABASE_URL: null }, tool, service, variableSet), /existing_tool_database_requires_review/)
assert.equal(organizationWrites.length, 0)
assert.deepEqual(configureOrcaOrganization(target, tool, service, variableSet), ['OIDC_ISSUER', 'LOGTO_API_RESOURCE', 'DATABASE_URL'])
assert.deepEqual(organizationWrites[0], [
  'variable', 'set', '--service', service, '--skip-deploys', '--json',
  'OIDC_ISSUER=https://pfwk8f.logto.app/oidc', 'LOGTO_API_RESOURCE=https://orcalabs.mx', 'DATABASE_URL=${{Postgres.DATABASE_URL}}'
])
const calls = []
const variables = { ISOTOOLS_API_KEY: 'old-fixture-key' }
const cli = (args, input) => { calls.push({ args, input }); return { success: true } }
const candidateSecrets = { SESSION_SECRET: 'fixture-new-session-secret-of-at-least-32-characters', TOOL_API_KEY: 'fixture-new-machine-key-of-at-least-32-characters' }
assert.deepEqual(missingRuntimeSecrets({}, candidateSecrets), candidateSecrets)
assert.deepEqual(missingRuntimeSecrets({ SESSION_SECRET: null, TOOL_API_KEY: candidateSecrets.TOOL_API_KEY }, candidateSecrets), {}, 'existing session secrets and matching machine keys are preserved')
assert.deepEqual(missingRuntimeSecrets({ SESSION_SECRET: 'different-existing-session-secret' }, candidateSecrets), { TOOL_API_KEY: candidateSecrets.TOOL_API_KEY }, 'session secrets are never rotated')
assert.deepEqual(missingRuntimeSecrets({}, {}), {})
assert.throws(() => missingRuntimeSecrets({ TOOL_API_KEY: 'different-existing-key' }, candidateSecrets), /existing_tool_key_requires_review/)
assert.throws(() => missingRuntimeSecrets({ TOOL_API_KEY: null }, candidateSecrets), /existing_tool_key_requires_review/, 'sealed machine key cannot be replaced using a candidate')
assert.throws(() => missingRuntimeSecrets({}, { ...candidateSecrets, SESSION_SECRET: 'short' }), /invalid_supplied_runtime_secret/)
assert.throws(() => missingRuntimeSecrets({}, { ...candidateSecrets, TOOL_API_KEY: candidateSecrets.TOOL_API_KEY + '\ninjected' }), /invalid_supplied_runtime_secret/)
const secretWrites = []
const secretVariables = {}
assert.deepEqual(configureRuntimeSecrets(secretVariables, service, missingRuntimeSecrets(secretVariables, candidateSecrets), (args, input) => secretWrites.push({ args, input })), ['SESSION_SECRET', 'TOOL_API_KEY'])
assert.deepEqual(secretVariables, candidateSecrets)
assert.equal(secretWrites.length, 2)
for (const call of secretWrites) {
  assert.ok(call.args.includes('--stdin') && call.args.includes('--skip-deploys'))
  assert.ok(call.args.every(arg => !Object.values(candidateSecrets).some(secret => arg.includes(secret))), 'runtime secrets never appear in CLI arguments')
  assert.ok(Object.values(candidateSecrets).includes(call.input))
}
const acceptedKey = async (url, options) => {
  assert.equal(options.method, undefined, 'key verification is GET only')
  assert.equal(options.headers['x-api-key'], 'valid-fixture-key')
  return new Response(JSON.stringify({ consumer: tool, consumes: ['ERP_SALES_PERIOD_CLOSED'], events: [] }))
}
assert.deepEqual(await configureCentralKey(variables, tool, service, 'valid-fixture-key', cli, acceptedKey), { supplied: true, changed: true })
assert.equal(calls.length, 1)
assert.equal(calls[0].input, 'valid-fixture-key')
assert.ok(calls[0].args.includes('--stdin'))
assert.ok(calls[0].args.every(arg => !arg.includes('valid-fixture-key')), 'key is not a command-line argument')
assert.equal(variables.ISOTOOLS_API_KEY, 'valid-fixture-key')
assert.deepEqual(await configureCentralKey(variables, tool, service, 'valid-fixture-key', cli, acceptedKey), { supplied: true, changed: false })
assert.equal(calls.length, 1, 'matching key is preserved')
await assert.rejects(configureCentralKey(variables, tool, service, 'invalid-fixture', cli, async () => new Response('{}', { status: 401 })), /supplied_central_key_rejected/)
assert.equal(calls.length, 1, 'rejected key is never written')
await assert.rejects(configureCentralKey({ ISOTOOLS_API_KEY: null }, tool, service, 'valid-fixture-key', cli, acceptedKey), /sealed_central_key_requires_review/)
assert.deepEqual(await configureCentralKey(variables, tool, service, '', cli, acceptedKey), { supplied: false, changed: false })
const serviceId = 'e3638694-09d1-4e56-9060-207657d62b89'
const auth = { ISSUER_ENDPOINT: 'https://idp.fixture.invalid/oidc', APP_ID: 'fixture-client', APP_SECRETS: 'fixture-client-secret', SESSION_SECRET: 'fixture-session-secret-at-least-32-characters', OIDC_REDIRECT_URI: 'https://cpa.orcalabs.mx/auth/callback' }
const initial = runtimePlan(tool, service, { ...auth, RAILWAY_SERVICE_ID: serviceId, ISOTOOLS_API_KEY: 'never-change-this-key' }, { volumes: [] })
assert.equal(initial.createVolume, true)
assert.equal(initial.volumeServiceId, serviceId, 'volume creation uses the service ID rather than its name')
assert.throws(() => runtimePlan(tool, service, auth, { volumes: [] }), /missing_volume_service_id/)
assert.ok(initial.assignments.includes('TOOL_STATE_DIR=/data'))
assert.ok(initial.assignments.includes('TOOL_CONSUMER_ENABLED=false'))
assert.ok(initial.assignments.every(value => !value.includes('never-change-this-key') && !value.startsWith('ISOTOOLS_API_KEY=')))
assert.ok(initial.assignments.every(value => !/^(SESSION_SECRET|APP_SECRETS|OIDC_CLIENT_SECRET|ISSUER_ENDPOINT|APP_ID)=/.test(value)), 'runtime preparation preserves authentication values')
const existing = { volumes: [{ serviceName: service, mountPath: '/existing' }] }
const reuse = runtimePlan(tool, service, { ...auth, TOOL_STATE_DIR: '/existing/cursors', TOOL_CONSUMER_ENABLED: 'true' }, existing)
assert.equal(reuse.createVolume, false)
assert.ok(reuse.assignments.includes('TOOL_STATE_DIR=/existing/cursors'))
assert.ok(reuse.assignments.every(value => !value.startsWith('TOOL_CONSUMER_ENABLED=')))
assert.equal(stateDirectoryIsPersistent(existing, service, '/existing/cursors'), true)
assert.equal(stateDirectoryIsPersistent(existing, service, '/existing-elsewhere'), false)
assert.equal(runtimePlan(tool, service, { ...auth, TOOL_STATE_DIR: '/existing/../outside' }, existing).assignments.includes('TOOL_STATE_DIR=/existing'), true)
assert.throws(() => runtimePlan(tool, service, auth, { volumes: [{ serviceName: service, mountPath: '/data', isPendingDeletion: true }] }), /existing_volume_requires_review/)
assert.throws(() => runtimePlan(tool, service, {}, existing), /sso_configuration_incomplete/)
assert.throws(() => runtimePlan(tool, service, { ...auth, APP_SECRETS: '' }, existing), /sso_configuration_incomplete/)
assert.throws(() => runtimePlan(tool, service, { ...auth, OIDC_REDIRECT_URI: 'https://tpp.orcalabs.mx/auth/callback' }, existing), /sso_configuration_incomplete/)
assert.equal(runtimePlan(tool, service, { ...auth, TOOL_API_KEY: null, SESSION_SECRET: null, APP_SECRETS: null }, existing).createVolume, false, 'sealed secrets are preserved')
assert.throws(() => runtimePlan(tool, service, { ...auth, TOOL_CONSUMER_ENABLED: 'true', TOOL_STATE_DIR: '/ephemeral' }, existing), /existing_state_directory_requires_review/)
const report = { api_url_matches: true, consumer_enabled: false, central_api_key_works: false, tool_id_matches: true, dockerfile_matches: true, sso_configured: true, redirect_uri_matches: true, state_directory_persistent: true, health_url: 'https://cpa.orcalabs.mx/health' }
assert.equal(deploymentConfigurationReady(report), true, 'paused service may deploy while its central key is pending')
assert.equal(deploymentConfigurationReady({ ...report, consumer_enabled: true }), false, 'active worker cannot deploy with a rejected key')
assert.equal(deploymentConfigurationReady({ ...report, consumer_enabled: true, central_api_key_works: true }), true)
assert.equal(deploymentConfigurationReady({ ...report, state_directory_persistent: false }), false)
assert.equal(deploymentConfigurationReady({ ...report, sso_configured: false }), false)
assert.equal(deploymentConfigurationReady({ ...report, redirect_uri_matches: false }), false)
const sha = 'a'.repeat(40)
const health = { status: 'ok', service: 'isotools-tool', tool, auth: 'sso', build_sha: sha }
assert.equal(deploymentIsCurrent(health, tool, sha), true)
assert.equal(deploymentIsCurrent({ status: 'ok', service: 'isotools-tool' }, tool, sha), false, 'old deployment returning HTTP 200 is insufficient')
assert.equal(deploymentIsCurrent({ ...health, build_sha: 'b'.repeat(40) }, tool, sha), false)
assert.equal(deploymentIsCurrent({ ...health, tool: 'track_project_progress' }, tool, sha), false)
assert.equal(deploymentIsCurrent({ ...health, auth: 'open' }, tool, sha), false, 'HTTP 200 without SSO cannot pass deployment')
console.log('Railway preparation: required SSO, callback identity, volume reuse, active-consumer and secret preservation PASS')
