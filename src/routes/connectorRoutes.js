import { Router } from 'express';
import {
  listConnectors,
  getConnectorDetail,
  runConnectorNow,
  resetConnectorCursor
} from '../controllers/connectorsController.js';
import { apiKeyAuth } from '../middleware/apiKeyAuth.js';
import { rateLimit } from '../middleware/rateLimit.js';

const router = Router();
const platformOnly = { platformOnly: true };

// Lectura del estado del plano de conectores.
router.get('/', apiKeyAuth(['events:read'], platformOnly), rateLimit(), listConnectors);
router.get('/:connectorId', apiKeyAuth(['events:read'], platformOnly), rateLimit(), getConnectorDetail);

// Operaciones que producen eventos o mueven cursores: requieren escritura.
router.post('/:connectorId/run', apiKeyAuth(['events:write'], platformOnly), rateLimit(), runConnectorNow);
router.post('/:connectorId/reset', apiKeyAuth(['events:write'], platformOnly), rateLimit(), resetConnectorCursor);

export default router;
