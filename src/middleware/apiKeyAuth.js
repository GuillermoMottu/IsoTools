import crypto from 'crypto';
import pool from '../db/index.js';
import { verifyEventsToken, validOrganizationId } from '../auth/event-organization.js';

export function apiKeyAuth (requiredScopes = [], { platformOnly = false } = {}) {
  return async function apiKeyMiddleware (req, res, next) {
    try {
      const apiKey = req.header('x-api-key');
      const authorization = req.header('authorization');
      res.set('Cache-Control', 'no-store');
      if (authorization) {
        if (apiKey) return res.status(400).json({ error: 'multiple_credentials' });
        if (platformOnly) return res.status(403).json({ error: 'platform_credential_required' });
        const token = /^Bearer ([^\s,]+)$/i.exec(authorization)?.[1];
        if (!token) return res.status(401).json({ error: 'invalid_token' });
        let identity;
        try { identity = await verifyEventsToken(token); } catch { return res.status(401).json({ error: 'invalid_organization_token' }); }
        if (!requiredScopes.every(scope => identity.scopes.includes(scope))) return res.status(403).json({ error: 'insufficient_scope' });
        req.eventOrganizationId = identity.organizationId;
        return next();
      }
      if (!apiKey) {
        return res.status(401).json({ error: 'API key required' });
      }

      const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');

      const { rows } = await pool.query(
        'SELECT id, scopes, active, organization_id FROM api_keys WHERE key_hash = $1 LIMIT 1',
        [keyHash]
      );

      const keyRow = rows[0];

      if (!keyRow || keyRow.active === false) {
        return res.status(401).json({ error: 'Invalid API key' });
      }

      const hasScopes = requiredScopes.every((scope) => keyRow.scopes.includes(scope));

      if (!hasScopes) {
        return res.status(403).json({ error: 'Insufficient scope' });
      }

      const platform = keyRow.organization_id === null && keyRow.scopes.includes('events:platform');
      if (platformOnly && !platform) return res.status(403).json({ error: 'platform_credential_required' });
      if (!platform && !validOrganizationId(keyRow.organization_id)) return res.status(403).json({ error: 'organization_required' });
      req.eventOrganizationId = platform ? undefined : keyRow.organization_id;

      await pool.query('UPDATE api_keys SET last_used_at = NOW() WHERE id = $1', [keyRow.id]);

      req.apiKey = {
        id: keyRow.id,
        scopes: keyRow.scopes
      };

      return next();
    } catch (error) {
      return next(error);
    }
  };
}
