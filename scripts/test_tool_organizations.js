import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import pg from 'pg'

const database = new URL(process.env.ISOTOOLS_QA_DATABASE_URL)
assert.ok(['127.0.0.1', 'localhost'].includes(database.hostname) && database.pathname === '/isotools_test')
const issuer = 'https://logto-fixture.invalid/oidc'
const audience = 'https://tool.fixture.invalid/api'
const orgA = 'fixture-usual'
const orgB = 'fixture-new'
const clientId = 'fixture-tool'
const keys = await generateKeyPair('RS256')
const jwk = { ...await exportJWK(keys.publicKey), alg: 'RS256', kid: 'qa' }
const temp = await mkdtemp(path.join(os.tmpdir(), 'isotools-organization-'))
const db = new pg.Client({ connectionString: database.href })
await db.connect()
const schema = `tool_org_${randomBytes(8).toString('hex')}`
const serviceDatabase = new URL(database)
serviceDatabase.searchParams.set('options', `-c search_path=${schema}`)
let runtime
const server = createServer((req, res) => runtime.app(req, res))
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
Object.assign(process.env, { OIDC_ISSUER: '', LOGTO_ENDPOINT: issuer, OIDC_CLIENT_ID: clientId, OIDC_CLIENT_SECRET: 'fixture-secret', OIDC_REDIRECT_URI: `${base}/auth/callback`, SESSION_SECRET: 'fixture-session-secret-long-enough', LOGTO_API_RESOURCE: audience })
const originalFetch = globalThis.fetch
let authorization, organizations

function access (org, aud = audience, expiry = '5m') {
  return jwt({ organization_id: org, scope: 'tool:read tool:write' }, aud, expiry)
}

function jwt (claims, aud, expiry = '5m') {
  return new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'qa' }).setIssuer(issuer).setAudience(aud).setSubject('qa-user').setIssuedAt().setExpirationTime(expiry).sign(keys.privateKey)
}

globalThis.fetch = async (url, options) => {
  const urlString = String(url)
  if (!urlString.startsWith(issuer)) return originalFetch(url, options)
  if (urlString.endsWith('/.well-known/openid-configuration')) {
    return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`, response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], token_endpoint_auth_methods_supported: ['client_secret_post'], code_challenge_methods_supported: ['S256'] })
  }
  if (urlString.endsWith('/jwks')) return Response.json({ keys: [jwk] })
  const params = new URLSearchParams(options.body.toString())
  if (params.get('grant_type') === 'refresh_token') {
    assert.equal(params.get('resource'), null)
    assert.ok(organizations.includes(params.get('organization_id')))
    return Response.json({ token_type: 'Bearer', access_token: await jwt({}, `urn:logto:organization:${params.get('organization_id')}`) })
  }
  const idToken = await jwt({ organizations, nonce: authorization.searchParams.get('nonce') }, clientId)
  return Response.json({ token_type: 'Bearer', access_token: 'unscoped', id_token: idToken, refresh_token: 'fixture-refresh' })
}

async function login (memberships, requested) {
  organizations = memberships
  const start = await fetch(`${base}/auth/login${requested ? `?organization_id=${requested}` : ''}`, { redirect: 'manual' })
  assert.equal(start.status, 302)
  authorization = new URL(start.headers.get('location'))
  assert.equal(authorization.searchParams.get('resource'), null)
  return fetch(`${base}/auth/callback?code=fixture&state=${authorization.searchParams.get('state')}`, { redirect: 'manual', headers: { cookie: start.headers.getSetCookie()[0].split(';')[0] } })
}

try {
  await db.query(`CREATE SCHEMA ${schema}`)
  await db.query(`SET search_path TO ${schema}`)
  await db.query('CREATE TABLE subscriptions (organization_id text, tool_name text, status text, current_period_end timestamptz)')
  await db.query(await readFile(new URL('../db/tool-organizations.sql', import.meta.url), 'utf8'))
  const { createToolApp } = await import('../src/tool-server.js')
  const { runComparePlannedVsActualTool, runTrackProjectProgressTool } = await import('../src/services/compareTrackDemoService.js')
  const dist = path.join(temp, 'dist')
  await mkdir(dist)
  await writeFile(path.join(dist, 'index.html'), 'tool shell')
  for (const [tool, name, inputType, outputType, sample] of [
    ['compare_planned_vs_actual', 'cpa', 'ERP_SALES_PERIOD_CLOSED', 'PRODUCTION_VARIANCE_DETECTED', runComparePlannedVsActualTool({ scenario: 'critical' })],
    ['track_project_progress', 'tpp', 'KPI_REPORT_GENERATED', 'PROJECT_AT_RISK', runTrackProjectProgressTool({ scenario: 'at_risk' })]
  ]) {
    await db.query("INSERT INTO subscriptions VALUES ($1,$3,'active',NOW() + interval '1 day'), ($2,$3,'active',NOW() + interval '1 day')", [orgA, orgB, name])
    const fixture = { event_id: 'same-event-id', timestamp: '2026-12-14T00:00:00Z', asset_id: 'fixture', event_type: inputType, data: { ...sample.input, organization_id: orgA } }
    const rows = [{ ...fixture, seq: 1, organization_id: orgA, metadata: { organization_id: orgA } }]
    const published = []
    const fetcher = async (url, options) => {
      if (options.method === 'POST') {
        const event = JSON.parse(options.body)
        published.push(event)
        return Response.json({ status: 'accepted', event_id: event.event_id }, { status: 201 })
      }
      const cursor = Number(new URL(url).searchParams.get('since_seq'))
      return Response.json({ consumer: tool, consumes: [inputType], next_seq: rows.at(-1).seq, events: rows.filter(row => row.seq > cursor) })
    }
    runtime = await createToolApp({ NODE_ENV: 'production', TOOL_PAGE_ID: tool, TOOL_STATE_DIR: path.join(temp, name), WEB_DIST_DIR: dist, TOOL_INITIAL_CURSOR: '0', ISOTOOLS_API_KEY: 'fixture-core', DATABASE_URL: serviceDatabase.href }, { fetcher })
    const bearerA = await access(orgA)
    const session = await login([orgB])
    assert.equal(session.status, 302)
    const cookies = session.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ')
    assert.equal((await fetch(`${base}/`, { headers: { cookie: cookies } })).status, 200)
    const me = await (await fetch(`${base}/auth/me`, { headers: { cookie: cookies } })).json()
    assert.equal(me.user.role, 'Auditor')
    assert.ok(me.access_token)
    const read = bearer => fetch(`${base}/api/tool/status`, { headers: bearer ? { authorization: `Bearer ${bearer}` } : { cookie: cookies, 'x-organization-id': orgA } })
    assert.equal((await read()).status, 401)
    assert.equal((await read(await access(undefined))).status, 401)
    assert.equal((await read(await access(orgA, 'https://another.fixture.invalid'))).status, 401)
    assert.equal((await read(await access(orgA, `urn:logto:organization:${orgB}`))).status, 401)
    assert.equal((await read(await access(orgA, [`urn:logto:organization:${orgA}`, `urn:logto:organization:${orgB}`]))).status, 401)
    assert.equal((await read(await access(orgB, `urn:logto:organization:${orgB}`))).status, 200)
    const run = await fetch(`${base}/api/tool/${tool}/run`, { method: 'POST', headers: { authorization: `Bearer ${me.access_token}` } })
    assert.equal(run.status, 403)
    assert.equal((await read(await access(orgB, audience, '1s ago'))).status, 401)
    assert.equal((await runtime.consumer.tick()).status, 'ready')
    assert.equal(Object.keys((await (await read(bearerA)).json()).records).length, 1)
    assert.deepEqual((await (await read(me.access_token)).json()).records, {})
    rows.push({ ...fixture, seq: 2 }, { ...fixture, seq: 3, organization_id: orgA, metadata: { organization_id: orgB } },
      { ...fixture, seq: 4, organization_id: orgB, metadata: { organization_id: orgB } })
    assert.equal((await runtime.consumer.tick()).status, 'ready')
    assert.deepEqual(published.map(event => [event.event.type, event.metadata.organization_id]), [[outputType, orgA], [outputType, orgB]])
    assert.equal(runtime.consumer.snapshot().rejected['seq:2'].reason, 'invalid_event_organization')
    assert.equal(runtime.consumer.snapshot().rejected['seq:3'].reason, 'invalid_event_organization')
    const [{ organization_id: persisted }] = Object.values((await (await read(me.access_token)).json()).records)
    assert.equal(persisted, orgB)
    await db.query("UPDATE subscriptions SET current_period_end = NOW() - interval '1 second' WHERE organization_id=$1 AND tool_name=$2", [orgB, name])
    assert.equal((await read(me.access_token)).status, 403)
    const denied = await fetch(`${base}/index%2ehtml`, { headers: { cookie: cookies } })
    assert.equal(denied.status, 403)
    assert.match(await denied.text(), /https:\/\/orcalabs\.mx/)
    if (name === 'cpa') {
      assert.equal((await login([orgA, orgB])).status, 200)
      assert.equal((await login([orgA], orgB)).status, 403)
    }
    await runtime.stop()
    runtime = undefined
  }
  console.log('CPA/TPP: OIDC refresh with org, Bearer, empty history, overlapping IDs, quarantine, published org, active/expired subscription and purchase gate PASS')
} finally {
  await new Promise(resolve => server.close(resolve))
  await runtime?.stop()
  await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
  await db.end()
  await rm(temp, { recursive: true, force: true })
  globalThis.fetch = originalFetch
}
