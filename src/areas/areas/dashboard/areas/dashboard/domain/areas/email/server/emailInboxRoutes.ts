import express from 'express';
import { z } from '../../../lib/validation';
import { getDb, type Firestore } from '../../../server/db/firestore';
import { plaidWebhookLimiter } from '../../../server/middleware/rateLimiters';
import { redactForLogs } from '../../../lib/logRedaction';
import { verifySvixSignature } from '../domain/resendInboundSignature';
import {
  EmailInboxError, emailAddressStatus, getConversation, getMessageHtmlDocument,
  handleResendInboundEvent, linkConversation, listConversations, refetchAttachment,
  replyToConversation, setEmailAddress, setEmailAddressEnabled,
} from './emailInboxService';

/**
 * The inbox routes (K-35). The workspace router mounts `emailInboxRouter` under
 * `/api/v1/workspaces/:workspaceId/email-inbox` behind owner/accountant/bookkeeper — a viewer or a
 * non-member gets nothing, and every handler re-checks the workspace id on the row it touches.
 * Address changes are the owner's alone (checked here from the role the mount already verified).
 * The receiving route is registered with the other signed webhooks, before the JSON parser.
 */

type AuthedRequest = express.Request & { user: { uid: string }; userRole?: string };

export const emailInboxRouter = express.Router({ mergeParams: true });

const actor = (req: express.Request) => ({
  workspaceId: String((req.params as Record<string, string>).workspaceId),
  uid: (req as unknown as AuthedRequest).user.uid,
});

function requireOwner(req: express.Request): void {
  if ((req as unknown as AuthedRequest).userRole !== 'owner') {
    throw new EmailInboxError(403, 'Only the workspace owner can change the receiving address.', 'OWNER_ONLY');
  }
}

function sendError(res: express.Response, err: unknown): void {
  if (err instanceof z.ZodError) {
    res.status(400).json({ status: 'error', message: 'Invalid request', details: err.issues });
    return;
  }
  if (err instanceof EmailInboxError) {
    res.status(err.status).json({ status: 'error', message: err.message, code: err.code });
    return;
  }
  console.error('[Email inbox]', redactForLogs(err instanceof Error ? err.message : String(err)));
  res.status(500).json({ status: 'error', message: 'The email inbox could not do that just now' });
}

const addressBody = z.object({ localPart: z.string().trim().max(40).optional() }).strict();
const enabledBody = z.object({ enabled: z.boolean() }).strict();
const linkBody = z.object({
  customerId: z.string().trim().max(200).nullable().optional(),
  vendorId: z.string().trim().max(200).nullable().optional(),
  invoiceId: z.string().trim().max(200).nullable().optional(),
  billId: z.string().trim().max(200).nullable().optional(),
}).strict();
const replyBody = z.object({
  text: z.string().trim().min(1).max(10_000),
  subject: z.string().trim().max(500).optional(),
}).strict();

emailInboxRouter.get('/address', async (req, res) => {
  try {
    res.json({ status: 'success', ...(await emailAddressStatus(getDb(), actor(req).workspaceId)) });
  } catch (err) { sendError(res, err); }
});

emailInboxRouter.post('/address', async (req, res) => {
  try {
    requireOwner(req);
    const body = addressBody.parse(req.body);
    const { workspaceId, uid } = actor(req);
    const record = await setEmailAddress(getDb(), { workspaceId, uid, localPart: body.localPart });
    res.json({ status: 'success', ...(await emailAddressStatus(getDb(), workspaceId)), record });
  } catch (err) { sendError(res, err); }
});

emailInboxRouter.patch('/address', async (req, res) => {
  try {
    requireOwner(req);
    const body = enabledBody.parse(req.body);
    const { workspaceId } = actor(req);
    await setEmailAddressEnabled(getDb(), workspaceId, body.enabled);
    res.json({ status: 'success', ...(await emailAddressStatus(getDb(), workspaceId)) });
  } catch (err) { sendError(res, err); }
});

emailInboxRouter.get('/conversations', async (req, res) => {
  try {
    const limit = Number(req.query.limit ?? 50);
    const before = typeof req.query.before === 'string' && req.query.before ? req.query.before : undefined;
    const page = await listConversations(getDb(), actor(req).workspaceId, {
      limit: Number.isFinite(limit) ? limit : 50,
      ...(before ? { before } : {}),
    });
    res.json({ status: 'success', ...page });
  } catch (err) { sendError(res, err); }
});

emailInboxRouter.get('/conversations/:conversationId', async (req, res) => {
  try {
    const { workspaceId } = actor(req);
    const id = String((req.params as Record<string, string>).conversationId);
    const before = typeof req.query.before === 'string' && req.query.before ? req.query.before : undefined;
    res.json({ status: 'success', ...(await getConversation(getDb(), workspaceId, id, before ? { before } : {})) });
  } catch (err) { sendError(res, err); }
});

emailInboxRouter.get('/messages/:messageId/html', async (req, res) => {
  try {
    const { workspaceId } = actor(req);
    const id = String((req.params as Record<string, string>).messageId);
    const allowExternalImages = req.query.images === '1';
    const html = await getMessageHtmlDocument(getDb(), workspaceId, id, allowExternalImages);
    res.json({ status: 'success', html });
  } catch (err) { sendError(res, err); }
});

emailInboxRouter.post('/messages/:messageId/attachments/:attachmentId/refetch', async (req, res) => {
  try {
    const { workspaceId } = actor(req);
    const params = req.params as Record<string, string>;
    const attachment = await refetchAttachment(getDb(), workspaceId, String(params.messageId), String(params.attachmentId));
    res.json({ status: 'success', attachment });
  } catch (err) { sendError(res, err); }
});

emailInboxRouter.patch('/conversations/:conversationId/links', async (req, res) => {
  try {
    const body = linkBody.parse(req.body);
    const { workspaceId } = actor(req);
    const id = String((req.params as Record<string, string>).conversationId);
    // Explicit nulls pass through (they mean "clear this link"); only omitted fields stay out of the change.
    const links: Parameters<typeof linkConversation>[3] = {};
    if (body.customerId !== undefined) links.linkedCustomerId = body.customerId;
    if (body.vendorId !== undefined) links.linkedVendorId = body.vendorId;
    if (body.invoiceId !== undefined) links.linkedInvoiceId = body.invoiceId;
    if (body.billId !== undefined) links.linkedBillId = body.billId;
    const conversation = await linkConversation(getDb(), workspaceId, id, links);
    res.json({ status: 'success', conversation });
  } catch (err) { sendError(res, err); }
});

emailInboxRouter.post('/conversations/:conversationId/reply', async (req, res) => {
  try {
    const body = replyBody.parse(req.body);
    const { workspaceId, uid } = actor(req);
    const id = String((req.params as Record<string, string>).conversationId);
    const message = await replyToConversation(getDb(), { workspaceId, uid, conversationId: id, text: body.text, subject: body.subject });
    res.json({ status: 'success', message });
  } catch (err) { sendError(res, err); }
});

// ------------------------------------------------------------------ receiving (Resend "email received")

const normalizeHeaders = (raw: express.Request['headers']): Record<string, string | undefined> => {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') out[key.toLowerCase()] = value;
    else if (Array.isArray(value) && value.length > 0) out[key.toLowerCase()] = value[0];
  }
  return out;
};

/** One signed delivery in, one stored message. Exported for tests like the gateway's dispatch. */
export async function dispatchResendInboundRequest(req: express.Request, res: express.Response, dbOverride?: Firestore): Promise<void> {
  const secret = process.env.RESEND_INBOUND_WEBHOOK_SECRET?.trim();
  if (!secret) {
    res.status(503).json({ error: 'Email receiving is not set up on this server yet; safe to retry' });
    return;
  }
  const rawBody = Buffer.isBuffer(req.body) ? req.body : null;
  if (!rawBody) {
    res.status(400).json({ error: 'Raw webhook body required' });
    return;
  }
  const headers = normalizeHeaders(req.headers);
  const verified = verifySvixSignature({
    secret,
    svixId: headers['svix-id'],
    timestampHeader: headers['svix-timestamp'],
    signatureHeader: headers['svix-signature'],
    rawBody,
    nowSeconds: Math.floor(Date.now() / 1000),
  });
  if (!verified) {
    res.status(401).json({ error: 'Invalid webhook signature' });
    return;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody.toString('utf8')) as unknown;
  } catch {
    res.status(400).json({ error: 'Malformed JSON webhook body' });
    return;
  }
  const eventType = payload && typeof payload === 'object' ? String((payload as Record<string, unknown>).type ?? '') : '';
  if (eventType !== 'email.received') {
    res.status(200).json({ ok: true, ignored: true });
    return;
  }
  try {
    const outcome = await handleResendInboundEvent(dbOverride ?? getDb(), payload);
    if (outcome.kind === 'in_flight') {
      res.status(409).json({ error: 'This delivery is being taken already; safe to retry', messageId: outcome.messageId });
      return;
    }
    res.status(200).json({ ok: true, ...outcome });
  } catch (err) {
    console.error('[Email inbox webhook]', redactForLogs(err instanceof Error ? err.message : String(err)));
    res.status(500).json({ error: 'Receiving that email failed; safe to retry' });
  }
}

/** Mounted before the JSON parser (webhookRoutes.ts) so the signature is checked over the exact raw bytes. */
export function registerEmailInboxWebhookRoutes(app: express.Express): void {
  app.post('/api/webhooks/resend-inbound', plaidWebhookLimiter, express.raw({ type: '*/*', limit: '512kb' }), (req, res) => {
    dispatchResendInboundRequest(req, res).catch(() => {
      if (!res.headersSent) res.status(500).json({ error: 'Email receiving failed; safe to retry' });
    });
  });
}
