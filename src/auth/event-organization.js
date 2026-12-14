import { createRemoteJWKSet, jwtVerify } from 'jose';

const issuer = `${(process.env.LOGTO_ENDPOINT || 'https://pfwk8f.logto.app').replace(/\/+$/, '')}/oidc`;
const keys = createRemoteJWKSet(new URL(`${issuer}/jwks`));
const audience = process.env.LOGTO_EVENTS_AUDIENCE?.trim();

export function validOrganizationId (value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export async function verifyEventsToken (token) {
  if (!audience) throw new Error('events_audience_required');
  const { payload } = await jwtVerify(token, keys, { issuer, audience, requiredClaims: ['exp', 'sub', 'organization_id'] });
  if (!validOrganizationId(payload.organization_id) || typeof payload.sub !== 'string' || !payload.sub) throw new Error('organization_required');
  return { organizationId: payload.organization_id, scopes: typeof payload.scope === 'string' ? payload.scope.split(/\s+/) : [] };
}
