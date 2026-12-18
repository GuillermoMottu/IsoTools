import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { organizationSettings } from '../src/tool-organization-config.js'

let client
try {
  const databaseUrl = organizationSettings(process.env).database?.value
  if (!databaseUrl) throw new Error('database_url_required')
  client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5000, statement_timeout: 15000 })
  await client.connect()
  await client.query('BEGIN')
  await client.query('SET LOCAL search_path TO public')
  await client.query("SET LOCAL lock_timeout TO '8s'")
  // Both services can deploy concurrently against the same database.
  await client.query("SELECT pg_advisory_xact_lock(hashtext('isotools.tool_organization_records'))")
  await client.query('SELECT organization_id, tool_name, status, current_period_end FROM public.subscriptions LIMIT 0')
  await client.query(await readFile(new URL('../db/tool-organizations.sql', import.meta.url), 'utf8'))
  await client.query('SELECT organization_id, tool_name, record_id, input, evaluation, event_seq FROM public.tool_organization_records LIMIT 0')
  await client.query('COMMIT')
  console.log('[tool migration] organization tables ready')
} catch (error) {
  const code = /^[A-Z0-9_]{5,20}$/.test(error.code || '') ? error.code : 'migration_failed'
  console.error(`[tool migration] ${code}`)
  process.exitCode = 1
} finally {
  await client?.end()
}
