import express from 'express';
import { getDb, type Firestore } from '../db/firestore';
import {
  handleInboundProviderWebhook,
  hasInboundWebhookProcessor,
} from '../integrations/inboundWebhookGateway';
import { registerStripeConnectWebhookProcessor } from '../integrations/stripeConnectService';
import { plaidWebhookLimiter } from '../middleware/rateLimiters';

function normalizeHeaders(raw: express.Request['headers']): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') out[k.toLowerCase()] = v;
    else if (Array.isArray(v) && v.length > 0) out[k.toLowerCase()] = v[0];
  }
  return out;
}

export async function dispatchInboundWebhookRequest(
  req: express.Request,
  res: express.Response,
  dbOverride?: Firestore,
): Promise<void> {
  const rawBody = Buffer.isBuffer(req.body) ? req.body : null;
  if (!rawBody) {
    res.status(400).json({ error: 'Raw webhook body required' });
    return;
  }
  const headers = normalizeHeaders(req.headers);
  const queryConn = typeof req.query.connectionId === 'string' ? req.query.connectionId : '';
  const connectionId = (queryConn || headers['x-ledgerflow-connection-id'] || '').trim();
  const provider = String(req.params.provider ?? '');

  const outcome = await handleInboundProviderWebhook({
    db: dbOverride ?? getDb(),
    provider,
    connectionId,
    rawBody,
    headers,
  });
  res.status(outcome.httpStatus).json(outcome.body);
}

/**
 * Unified inbound provider webhook gateway (#1073 §3 INT-1).
 * Mounted before `express.json()` so HMAC-SHA256 signatures are verified over exact raw bytes.
 */
export function registerInboundWebhookGatewayRoutes(app: express.Express): void {
  if (!hasInboundWebhookProcessor('stripe')) {
    registerStripeConnectWebhookProcessor();
  }
  app.post('/api/webhooks/:provider', plaidWebhookLimiter, express.raw({ type: '*/*', limit: '512kb' }), (req, res) => {
    dispatchInboundWebhookRequest(req, res).catch(() => {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Inbound webhook gateway error' });
      }
    });
  });
}
