import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import express from 'express';

const database = new URL(process.env.ISOTOOLS_QA_DATABASE_URL);
assert.ok(['127.0.0.1', 'localhost'].includes(database.hostname) && database.pathname === '/isotools_test');
const issuer = 'https://logto-fixture.invalid/oidc';
const audience = 'https://api-events.fixture.invalid/api/v1/events';
Object.assign(process.env, { DATABASE_URL: database.href, LOGTO_ENDPOINT: new URL(issuer).origin, LOGTO_EVENTS_AUDIENCE: audience, RATE_LIMIT_ENABLED: 'false', STRIPE_SECRET_KEY: 'sk_test_fixture' });
const originalFetch = globalThis.fetch;
const keys = await generateKeyPair('RS256');
const publicKey = { ...await exportJWK(keys.publicKey), alg: 'RS256', kid: 'qa' };
globalThis.fetch = (url, options) => String(url) === `${issuer}/jwks` ? Promise.resolve(Response.json({ keys: [publicKey] })) : originalFetch(url, options);

const { default: events } = await import('../src/routes/eventsRoutes.js');
const { default: connectors } = await import('../src/routes/connectorRoutes.js');
const { default: pool } = await import('../src/db/index.js');
const { ensureSchema } = await import('../src/db/migrate.js');
const { handleStripeEvent, stripe } = await import('../src/services/billingService.js');
const app = express().use(express.json()).use('/events', events).use('/connectors', connectors);
const server = await new Promise(resolve => {
  const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
});
const base = `http://127.0.0.1:${server.address().port}`;
const run = Date.now().toString(36);
const orgA = `fixture-a-${run}`;
const orgB = `fixture-b-${run}`;
const organization = org => ({ organization_id: org });

async function token (org, scope = 'events:read events:write', aud = audience) {
  return new SignJWT({ ...organization(org), scope }).setProtectedHeader({ alg: 'RS256', kid: 'qa' })
    .setIssuer(issuer).setAudience(aud).setSubject('fixture').setExpirationTime('5m').sign(keys.privateKey);
}

async function request (route, credential, body) {
  const headers = typeof credential === 'string' ? { authorization: `Bearer ${credential}` } : credential;
  const response = await fetch(`${base}${route}`, body ? { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) } : { headers });
  return { response, payload: await response.json() };
}

function event (type, org) {
  return {
    event_id: `${run}-${type}`, timestamp: new Date().toISOString(), platform_version: '1',
    module: { id: 'qa', version: '1' }, asset: { asset_id: 'fixture' }, event: { type },
    data: {}, metadata: organization(org)
  };
}

async function verifyToolRoundTrip (toolsCheckout) {
  process.env.TOOL_URL_COMPARE_PLANNED_VS_ACTUAL = 'https://cpa.fixture.invalid';
  process.env.TOOL_URL_TRACK_PROJECT_PROGRESS = 'https://tpp.fixture.invalid';
  const { reloadDeployments } = await import('../src/services/deploymentService.js');
  reloadDeployments();
  const toolUrl = file => pathToFileURL(path.join(toolsCheckout, file));
  const { createToolConsumer } = await import(toolUrl('src/services/toolConsumer.js'));
  const { createToolOrganizationStore } = await import(toolUrl('src/services/toolOrganizationStore.js'));
  const { runComparePlannedVsActualTool, runTrackProjectProgressTool } = await import(toolUrl('src/services/compareTrackDemoService.js'));
  await pool.query(await readFile(toolUrl('db/tool-organizations.sql'), 'utf8'));
  const platformKey = `tool-fixture-platform-${run}`;
  await pool.query('INSERT INTO api_keys (key_hash, label, scopes) VALUES ($1,$2,$3)',
    [createHash('sha256').update(platformKey).digest('hex'), run, ['events:read', 'events:write', 'events:platform']]);
  const startSeq = (await pool.query('SELECT COALESCE(MAX(seq),0) AS seq FROM industrial_events')).rows[0].seq;
  const volume = await mkdtemp(path.join(os.tmpdir(), 'isotools-core-roundtrip-'));
  try {
    for (const [tool, name, type, output, data] of [
      ['compare_planned_vs_actual', 'cpa', 'ERP_SALES_PERIOD_CLOSED', 'PRODUCTION_VARIANCE_DETECTED', runComparePlannedVsActualTool({ scenario: 'critical' }).input],
      ['track_project_progress', 'tpp', 'KPI_REPORT_GENERATED', 'PROJECT_AT_RISK', runTrackProjectProgressTool({ scenario: 'at_risk' }).input]
    ]) {
      await pool.query(`INSERT INTO subscriptions (organization_id, tool_name, status, current_period_end)
        VALUES ($1,$2,'active',NOW() + interval '1 day') ON CONFLICT (organization_id, tool_name) DO UPDATE SET status = EXCLUDED.status, current_period_end = EXCLUDED.current_period_end`, [orgA, name]);
      const root = { ...event(type, orgA), event_id: `${run}-roundtrip-${type}`, module: { id: type === 'KPI_REPORT_GENERATED' ? 'generate_kpis' : 'sync_erp_data_local', version: '1' }, data };
      const store = createToolOrganizationStore(pool.query.bind(pool), name);
      assert.equal((await request('/events', await token(orgA), root)).response.status, 201);
      const consumer = await createToolConsumer({ toolId: tool, apiUrl: base, apiKey: platformKey, stateDir: volume, initialCursor: startSeq, organizationStore: store, logger: () => {} });
      assert.equal((await consumer.tick()).status, 'ready');
      const { payload } = await request(`/events/chain/${root.event_id}`, await token(orgA));
      assert.equal(payload.events.filter(step => step.event === output && step.tool === tool && step.metadata.organization_id === orgA).length, 1, `${name} publishes exactly once through the federated path`);
      assert.deepEqual(Object.keys((await store.history(orgB)).records), []);
      assert.ok(Object.keys((await store.history(orgA)).records).length);
    }
    console.log('Real HTTP/PostgreSQL round trip: ERP → CPA and KPI → TPP → CORE with one isolated output per tool PASS');
  } finally {
    await rm(volume, { recursive: true, force: true });
  }
}

try {
  await ensureSchema();
  const bearerA = await token(orgA);
  const bearerB = await token(orgB);
  const raw = `key-${run}`;
  await pool.query('INSERT INTO api_keys (key_hash, label, scopes, organization_id) VALUES ($1,$2,$3,$4), ($5,$2,$3,NULL)',
    [createHash('sha256').update(raw).digest('hex'), run, ['events:read', 'events:write'], orgA, createHash('sha256').update(`${raw}-legacy`).digest('hex')]);
  const machineKey = { 'x-api-key': raw };
  const invalidOrganization = event('PRODUCT_SPEC_UPDATED');
  assert.equal((await request('/events', bearerA, invalidOrganization)).response.status, 400);
  assert.equal((await request('/events', machineKey, event('PRODUCT_SPEC_UPDATED', orgB))).response.status, 403);
  assert.equal((await request('/events?since_seq=0', { 'x-api-key': `${raw}-legacy` })).response.status, 403);
  assert.equal((await request('/events?since_seq=0', await token(undefined))).response.status, 401);
  assert.equal((await request('/events?since_seq=0', await token(orgA, 'events:read', 'different-api'))).response.status, 401);
  assert.equal((await request('/connectors', bearerA)).response.status, 403);

  for (const type of ['PRODUCT_SPEC_UPDATED', 'MEASUREMENT_BATCH', 'ERP_SALES_PERIOD_CLOSED']) {
    assert.equal((await request('/events', bearerA, event(type, orgA))).response.status, 201);
    assert.equal((await request('/events', bearerA, event(type, orgA))).response.status, 200);
    assert.equal((await request('/events', bearerB, event(type, orgB))).response.status, 201);
  }
  for (const route of ['/events?since_seq=0', '/events/latest', '/events/subscriptions/compare_planned_vs_actual?since_seq=0']) {
    const resultA = await request(route, machineKey);
    const resultB = await request(route, bearerB);
    assert.equal(resultA.response.status, 200);
    assert.equal(resultB.response.status, 200);
    assert.ok(resultA.payload.events.length && resultB.payload.events.length);
    assert.ok(resultA.payload.events.every(row => row.organization_id === orgA && row.metadata.organization_id === orgA));
    assert.ok(resultB.payload.events.every(row => row.organization_id === orgB && row.metadata.organization_id === orgB));
  }
  const chain = `/events/chain/${run}-PRODUCT_SPEC_UPDATED`;
  for (const [bearer, org] of [[bearerA, orgA], [bearerB, orgB]]) {
    const { payload } = await request(chain, bearer);
    assert.ok(payload.events.length > 1, 'the native chain was executed');
    assert.ok(payload.events.every(row => row.organization_id === org && row.metadata.organization_id === org));
  }
  assert.deepEqual((await request(chain, await token(`empty-${run}`))).payload.events, []);
  const subscriptionId = `sub_fixture_${run}`;
  const subscription = {
    id: subscriptionId, status: 'active', current_period_end: Math.floor(Date.now() / 1000) + 3600,
    created: Math.floor(Date.now() / 1000), metadata: { organization_id: orgA }, latest_invoice: { status: 'paid' }
  };
  stripe().subscriptions.retrieve = async id => {
    assert.equal(id, subscriptionId);
    return subscription;
  };
  const entitlement = async () => (await pool.query('SELECT status FROM subscriptions WHERE organization_id = $1 AND tool_name = $2', [orgA, 'cpa'])).rows[0]?.status;
  const checkout = { payment_status: 'unpaid', subscription: subscriptionId, metadata: { organization_id: orgA, tools: 'cpa' } };
  await handleStripeEvent({ type: 'checkout.session.completed', data: { object: checkout } });
  assert.equal(await entitlement(), undefined);
  await handleStripeEvent({ type: 'checkout.session.completed', data: { object: { ...checkout, payment_status: 'paid' } } });
  assert.equal(await entitlement(), 'active');
  await pool.query("INSERT INTO subscriptions (organization_id, tool_name, stripe_subscription_id, status) VALUES ($1,'cpa',$2,'active')", [orgB, subscriptionId]);
  subscription.latest_invoice = { status: 'open', attempted: true };
  const invoice = { subscription: subscriptionId };
  await handleStripeEvent({ type: 'invoice.payment_failed', data: { object: invoice } });
  assert.equal(await entitlement(), 'past_due');
  subscription.latest_invoice.status = 'paid';
  await handleStripeEvent({ type: 'invoice.paid', data: { object: invoice } });
  await handleStripeEvent({ type: 'invoice.payment_failed', data: { object: invoice } });
  assert.equal(await entitlement(), 'active', 'delivery out of order does not revoke a paid renewal');
  subscription.status = 'canceled';
  await handleStripeEvent({ type: 'customer.subscription.deleted', data: { object: subscription } });
  assert.equal(await entitlement(), 'canceled');
  assert.equal((await pool.query('SELECT status FROM subscriptions WHERE organization_id = $1 AND tool_name = $2', [orgB, 'cpa'])).rows[0].status, 'active');
  console.log('CORE: PostgreSQL, Bearer/M2M, event isolation and idempotency, list/latest/subscription/chain, Stripe checkout/failed/paid/canceled and late delivery PASS');
  if (process.env.ISOTOOLS_QA_TOOLS_CHECKOUT) await verifyToolRoundTrip(process.env.ISOTOOLS_QA_TOOLS_CHECKOUT);
} finally {
  await new Promise(resolve => server.close(resolve));
  await pool.end();
  globalThis.fetch = originalFetch;
}
