import { createRemoteJWKSet, jwtVerify } from 'jose'

export const organizationScope = 'urn:logto:scope:organizations'
export const readScope = 'tool:read'
export const writeScope = 'tool:write'
const organizationAudience = 'urn:logto:organization:'

export function validOrganizationId (value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
}

export function createOrganizationVerifier ({ issuer, organizationResource }, keys = createRemoteJWKSet(new URL(`${issuer.href.replace(/\/$/, '')}/jwks`))) {
  return async function verify (token) {
    const { payload } = await jwtVerify(token, keys, {
      issuer: issuer.href.replace(/\/$/, ''),
      requiredClaims: ['exp', 'sub', 'aud']
    })
    const audience = Array.isArray(payload.aud) && payload.aud.length === 1 ? payload.aud[0] : payload.aud
    if (typeof audience !== 'string') throw new Error('invalid_organization_audience')
    const organizationToken = audience.startsWith(organizationAudience)
    const organizationId = organizationToken ? audience.slice(organizationAudience.length) : payload.organization_id
    if (!organizationToken && audience !== organizationResource) throw new Error('invalid_organization_audience')
    if (Object.hasOwn(payload, 'organization_id') && payload.organization_id !== organizationId) throw new Error('organization_token_mismatch')
    if (!validOrganizationId(organizationId) || typeof payload.sub !== 'string' || !payload.sub) throw new Error('organization_required')
    const scopes = typeof payload.scope === 'string' ? payload.scope.split(/\s+/) : []
    const roles = scopes.includes(writeScope) ? ['OperationsManager'] : organizationToken || scopes.includes(readScope) ? ['Auditor'] : []
    return { organizationId, subject: payload.sub, roles, exp: payload.exp }
  }
}
