/**
 * Public server side for `/make-invoice` (job 1): save, token-gated PDF, token-gated email.
 *
 * Mount at `/api/v1/invoices/public/free` BEFORE `publicInvoiceRouter` (whose `/:token` route
 * would otherwise capture "free"). No sign-in is required and no workspace exists; every record is
 * isolated by its own unguessable `free_` capability token, and only a hash of that token is stored.
 * The mount carries `publicInvoiceLimiter`; this router adds stricter limits for save/email and for
 * PDF generation (the same strict PDF limiter the workspace document route uses).
 */
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from '../../lib/validation';
import { getDb } from '../db/firestore';
import type { Firestore } from '../db/firestore';
import { getTrustedAppUrl } from '../utils/urlHelper';
import {
  FreeInvoiceSaveSchema,
  PUBLIC_FREE_INVOICE_TOKEN_RE,
  PublicFreeInvoiceError,
  createPublicFreeInvoice,
  findPublicFreeInvoice,
  renderPublicFreeInvoicePdf,
  safePublicInvoiceFilename,
  sendPublicFreeInvoiceEmail,
  type PublicFreeInvoiceEmailLimits,
} from '../services/freeInvoiceService';

const PAPER = z.enum(['a4', 'letter']);

/** Empty strict body on email: a caller cannot choose or override the recipient. */
const EmailBodySchema = z.object({}).strict();

function sendPublicError(res: express.Response, err: unknown): void {
  if (err instanceof PublicFreeInvoiceError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: err.issues[0]?.message || 'Invalid invoice data.' });
    return;
  }
  console.error('Public free invoice error:', err);
  res.status(500).json({ error: 'The invoice could not be completed. Please try again.' });
}

function invalidToken(res: express.Response): void {
  res.status(404).json({ error: 'Invoice not found' });
}

function paperOf(value: unknown): 'a4' | 'letter' | null {
  if (value === undefined || value === null || value === '') return 'a4';
  const parsed = PAPER.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function tokenParam(req: express.Request, res: express.Response): string | null {
  const token = String((req.params as Record<string, string>).token || '');
  if (!PUBLIC_FREE_INVOICE_TOKEN_RE.test(token)) {
    invalidToken(res);
    return null;
  }
  return token;
}

export function createPublicFreeInvoiceRouter(
  getDbFn: () => Firestore = () => getDb(),
  emailLimits: PublicFreeInvoiceEmailLimits = {},
): express.Router {
  // Fresh limiters per router instance (production creates one router): save + email share a small
  // burst; PDF generation uses the same 10/minute limit as the workspace document PDF route.
  const writeLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      status: 'error',
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'Too many public invoice requests. Please wait a minute and try again.',
    },
  });
  const pdfLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      status: 'error',
      code: 'RATE_LIMIT_EXCEEDED',
      message: 'PDF generation rate limit reached. Please wait a moment before generating more documents.',
    },
  });
  const router = express.Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });

  // Save the public invoice behind a one-time capability token. No workspace, no posting.
  router.post('/', writeLimiter, async (req, res) => {
    try {
      const input = FreeInvoiceSaveSchema.parse(req.body ?? {});
      const saved = await createPublicFreeInvoice(getDbFn(), input);
      res.status(200).json({
        status: 'success',
        token: saved.token,
        expiresAt: saved.expiresAt,
        pdfPath: `/api/v1/invoices/public/free/${saved.token}/pdf`,
        emailAvailable: Boolean(input.customerEmail && input.customerEmail.trim()),
      });
    } catch (err) {
      sendPublicError(res, err);
    }
  });

  // Token-gated PDF from the same generateDocumentPdf used by the workspace invoice PDF route.
  router.get('/:token/pdf', pdfLimiter, async (req, res) => {
    try {
      const token = tokenParam(req, res);
      if (!token) return;
      const paper = paperOf(req.query.paper);
      if (!paper) {
        res.status(400).json({ error: 'paper must be a4 or letter' });
        return;
      }
      const record = await findPublicFreeInvoice(getDbFn(), token);
      if (!record) {
        invalidToken(res);
        return;
      }
      const pdfBuffer = await renderPublicFreeInvoicePdf(record, paper);
      if (req.query.format === 'json' || req.headers.accept?.includes('application/json')) {
        res.json({
          status: 'success',
          data: { filename: safePublicInvoiceFilename(record), pdfBase64: pdfBuffer.toString('base64') },
        });
        return;
      }
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${safePublicInvoiceFilename(record)}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(pdfBuffer);
    } catch (err) {
      sendPublicError(res, err);
    }
  });

  // Token-gated email to the stored customer address only; the request cannot pick a recipient.
  router.post('/:token/email', writeLimiter, async (req, res) => {
    try {
      const token = tokenParam(req, res);
      if (!token) return;
      EmailBodySchema.parse(req.body ?? {});
      const result = await sendPublicFreeInvoiceEmail(getDbFn(), token, getTrustedAppUrl(req), undefined, emailLimits);
      res.json({
        status: 'success',
        sent: true,
        to: result.to,
        sentAt: result.sentAt,
        ...(result.logRecorded ? {} : { warning: 'The email was sent, but the send log could not be updated.' }),
      });
    } catch (err) {
      sendPublicError(res, err);
    }
  });

  return router;
}

export const publicFreeInvoiceRouter = createPublicFreeInvoiceRouter();
