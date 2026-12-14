import { createRemoteJWKSet, jwtVerify } from 'jose'

export const organizationScope = 'urn:logto:scope:organizations'
export const readScope = 'tool:read'
export const writeScope = 'tool:write'

export function validOrganizationId (value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
}

export function createOrganizationVerifier ({ issuer, organizationResource }, keys = createRemoteJWKSet(new URL(`${issuer.href.replace(/\/$/, '')}/jwks`))) {
  return async function verify (token) {
    const { payload } = await jwtVerify(token, keys, {
      issuer: issuer.href.replace(/\/$/, ''),
      audience: organizationResource,
      requiredClaims: ['exp', 'sub', 'organization_id']
    })
    if (!validOrganizationId(payload.organization_id) || typeof payload.sub !== 'string' || !payload.sub) throw new Error('organization_required')
    const scopes = typeof payload.scope === 'string' ? payload.scope.split(/\s+/) : []
    const roles = scopes.includes(writeScope) ? ['OperationsManager'] : scopes.includes(readScope) ? ['Auditor'] : []
    return { organizationId: payload.organization_id, subject: payload.sub, roles, exp: payload.exp }
  }
}
