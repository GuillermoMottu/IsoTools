import pg from 'pg'
import { validOrganizationId } from '../tool-auth/organization-token.js'

export function createToolOrganizationStore (query, toolName) {
  function tenantParams (organizationId) {
    if (!validOrganizationId(organizationId)) throw new Error('organization_required')
    return [organizationId, toolName]
  }

  return {
    async subscribed (organizationId) {
      const { rows } = await query(`SELECT 1 FROM subscriptions
        WHERE organization_id = $1 AND tool_name = $2
          AND status = 'active' AND current_period_end > NOW()`, tenantParams(organizationId))
      return rows.length > 0
    },
    async history (organizationId) {
      const { rows } = await query(`SELECT record_id, input, evaluation FROM tool_organization_records
        WHERE organization_id = $1 AND tool_name = $2`, tenantParams(organizationId))
      return {
        records: Object.fromEntries(rows.map(row => [row.record_id, row.input])),
        evaluations: Object.fromEntries(rows.map(row => [row.record_id, row.evaluation]))
      }
    },
    async saveEvaluation (organizationId, recordId, input, evaluation, sequence) {
      await query(`INSERT INTO tool_organization_records
          (organization_id, tool_name, record_id, input, evaluation, event_seq)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (organization_id, tool_name, record_id) DO UPDATE
          SET input = EXCLUDED.input, evaluation = EXCLUDED.evaluation, event_seq = EXCLUDED.event_seq
        WHERE tool_organization_records.organization_id = $1
          AND tool_organization_records.event_seq < EXCLUDED.event_seq`,
      [...tenantParams(organizationId), recordId, input, evaluation, sequence])
    }
  }
}

export function connectToolOrganizationStore (connectionString, toolName) {
  const pool = new pg.Pool({ connectionString, max: 5, connectionTimeoutMillis: 5000, statement_timeout: 10000 })
  pool.on('error', () => console.error('[tool] organization database connection failed'))
  return { ...createToolOrganizationStore(pool.query.bind(pool), toolName), close: () => pool.end() }
}
