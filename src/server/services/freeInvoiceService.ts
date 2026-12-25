/**
 * Job 1 (free invoice maker unified with main invoicing): server-side saved public free invoice.
 *
 * A visitor on `/make-invoice` can save their invoice as a server record behind an unguessable
 * capability token, then get the SAME server PDF (`generateDocumentPdf`) and the SAME email
 * template/renderer/provider path (`resolveTemplate`/`renderEmail`/`sendMail`) as a workspace
 * invoice. There is no workspace, no posting, no accounting entry, no numbering allocation and no
 * tenant data: the record lives in its own server-only `publicFreeInvoices` collection, stores only
 * the SHA-256 of the token, expires after 30 days, and cannot be listed or edited by its holder.
 *
 * The saved document uses the main invoice model fields from `toInvoiceDraft()` (amountCents,
 * lineSumCents, taxAmountCents, taxBreakdown, items, currency minor units). Its PDF status is a
 * non-accounting label (`public_unposted`) so the document prints without a DRAFT/VOID stamp.
 */
import crypto from 'crypto';
import { z } from '../../lib/validation';
import type { Firestore } from '../db/firestore';
import type { Invoice } from '../../types';
import { freeInvoiceProblem, toInvoiceDraft, type FreeInvoice } from '../../lib/freeInvoice';
import { formatMoney } from '../../lib/moneyFormat';
import { renderEmail, resolveTemplate, type TemplateValues } from '../../lib/emailTemplates';
import { isEmailShape, trimEndChar } from '../../lib/textShape';
import { isMailConfigured, sendMail } from './mailer';
import { isSuppressed } from './documentEmailService';
import { generateDocumentPdf, type PdfDocument, type PdfWorkspace, type PaperSize } from './pdfService';
import { SharedRateLimiter } from '../middleware/sharedRateLimiter';

export const PUBLIC_FREE_INVOICE_COLLECTION = 'publicFreeInvoices';
export const PUBLIC_FREE_INVOICE_TTL_DAYS = 30;
export const PUBLIC_FREE_INVOICE_MAX_LINES = 200;
export const PUBLIC_FREE_INVOICE_TOKEN_RE = /^free_[a-f0-9]{64}$/;
export const PUBLIC_FREE_INVOICE_PDF_STATUS = 'public_unposted';
/** Public free-invoice email caps: one send per token, and these daily (UTC day) limits. */
export const PUBLIC_FREE_INVOICE_RECIPIENT_DAILY_LIMIT = 3;
export const PUBLIC_FREE_INVOICE_GLOBAL_DAILY_LIMIT = 100;
export const PUBLIC_FREE_INVOICE_CAP_SCOPE = 'public-free-invoice';
export const PUBLIC_FREE_INVOICE_CAP_WINDOW_MS = 86_400_000;

/** Test-only cap overrides; production uses the exported constants. */
export interface PublicFreeInvoiceEmailLimits {
  recipientDaily?: number;
  globalDaily?: number;
}

export class PublicFreeInvoiceError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'PublicFreeInvoiceError';
  }
}

export interface PublicFreeInvoiceRecord {
  id: string;
  tokenHash: string;
  hashPrefix: string;
  createdAt: string;
  expiresAt: string;
  /** The "From" text as typed; first line is the business name, the rest its address. */
  from: string;
  /** The "Bill to" text as typed. */
  to: string;
  /** Customer email captured when saved. Email sends go only here, never to a request-supplied address. */
  customerEmail?: string;
  /** Main invoice model draft from `toInvoiceDraft` (no workspaceId, no accounting side effects). */
  document: Partial<Invoice>;
  lastEmailedAt?: string;
  lastEmailedTo?: string;
  sendCount?: number;
}

/* -------------------------------------------------------------------------- */
/* Strict input validation                                                    */
/* -------------------------------------------------------------------------- */

const LineSchema = z.object({
  description: z.string().trim().max(300),
  quantity: z.number().finite().min(-1_000_000).max(1_000_000),
  rateCents: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
}).strict();

/** Strict public payload: no workspaceId, metadata, status, token or hidden fields are accepted. */
export const FreeInvoiceSaveSchema = z.object({
  from: z.string().trim().max(400),
  to: z.string().trim().max(300),
  number: z.string().trim().max(60),
  date: z.string().trim().max(10),
  dueDate: z.string().trim().max(10),
  currency: z.string().trim().regex(/^[A-Z]{3}$/, 'Choose a three-letter currency code.'),
  taxRate: z.number().finite(),
  lines: z.array(LineSchema).min(1).max(PUBLIC_FREE_INVOICE_MAX_LINES, `An invoice can have at most ${PUBLIC_FREE_INVOICE_MAX_LINES} lines.`),
  customerEmail: z.string().trim().max(254).optional(),
}).strict();

export type FreeInvoiceSaveInput = z.infer<typeof FreeInvoiceSaveSchema>;

/** Turn a validated payload into the shared free-invoice model, or throw a 400 with the user-facing reason. */
export function freeInvoiceFromInput(input: FreeInvoiceSaveInput): FreeInvoice {
  const invoice: FreeInvoice = {
    from: input.from,
    to: input.to,
    number: input.number,
    date: input.date,
    dueDate: input.dueDate,
    currency: input.currency,
    taxRate: input.taxRate,
    lines: input.lines.map(l => ({ description: l.description, quantity: l.quantity, rateCents: l.rateCents })),
    ...(input.customerEmail && input.customerEmail.trim() ? { customerEmail: input.customerEmail.trim() } : {}),
  };
  const problem = freeInvoiceProblem(invoice);
  if (problem) throw new PublicFreeInvoiceError(400, problem);
  return invoice;
}

/* -------------------------------------------------------------------------- */
/* Token and record helpers                                                   */
/* -------------------------------------------------------------------------- */

export const hashPublicFreeToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

/** Mint a high-entropy `free_` token. Only its hash is stored; the plaintext is returned once. */
export function mintPublicFreeToken(): { token: string; tokenHash: string; hashPrefix: string } {
  const token = `free_${crypto.randomBytes(32).toString('hex')}`;
  const tokenHash = hashPublicFreeToken(token);
  return { token, tokenHash, hashPrefix: tokenHash.slice(0, 6) };
}

/** Build the durable record for a validated invoice. Pure (except crypto) so tests can inspect it. */
export function buildPublicFreeInvoiceRecord(
  input: FreeInvoiceSaveInput,
  now = new Date(),
  token?: { token: string; tokenHash: string; hashPrefix: string },
): { record: PublicFreeInvoiceRecord; token: string } {
  const invoice = freeInvoiceFromInput(input);
  const minted = token || mintPublicFreeToken();
  const document = toInvoiceDraft(invoice);
  const record: PublicFreeInvoiceRecord = {
    id: `pfi_${crypto.randomBytes(12).toString('hex')}`,
    tokenHash: minted.tokenHash,
    hashPrefix: minted.hashPrefix,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + PUBLIC_FREE_INVOICE_TTL_DAYS * 86_400_000).toISOString(),
    from: input.from,
    to: input.to,
    ...(input.customerEmail && input.customerEmail.trim() ? { customerEmail: input.customerEmail.trim().toLowerCase() } : {}),
    document,
    sendCount: 0,
  };
  return { record, token: minted.token };
}

/** Save a new public free invoice and return its one-time capability token. */
export async function createPublicFreeInvoice(
  db: Firestore,
  input: FreeInvoiceSaveInput,
  now = new Date(),
): Promise<{ token: string; expiresAt: string }> {
  const { record, token } = buildPublicFreeInvoiceRecord(input, now);
  await db.collection(PUBLIC_FREE_INVOICE_COLLECTION).doc(record.id).set(record as unknown as Record<string, unknown>);
  return { token, expiresAt: record.expiresAt };
}

/**
 * Resolve a capability token to its live record. Malformed, unknown, expired and wrongly-shaped
 * tokens all return null so a guesser learns nothing; only the hash is queried.
 */
export async function findPublicFreeInvoice(db: Firestore, token: string, now = new Date()): Promise<PublicFreeInvoiceRecord | null> {
  if (typeof token !== 'string' || !PUBLIC_FREE_INVOICE_TOKEN_RE.test(token)) return null;
  const snap = await db.collection(PUBLIC_FREE_INVOICE_COLLECTION)
    .where('tokenHash', '==', hashPublicFreeToken(token)).limit(1).get();
  const doc = snap.docs[0];
  if (!doc) return null;
  const data = doc.data() as Partial<PublicFreeInvoiceRecord>;
  const id = typeof data.id === 'string' && data.id ? data.id : doc.id;
  const expires = typeof data.expiresAt === 'string' ? Date.parse(data.expiresAt) : Number.NaN;
  if (!Number.isFinite(expires) || expires <= now.getTime()) return null;
  if (!data.document || typeof data.document !== 'object' || typeof data.to !== 'string' || typeof data.from !== 'string') return null;
  return { ...(data as PublicFreeInvoiceRecord), id };
}

/* -------------------------------------------------------------------------- */
/* Shared PDF model and rendering                                             */
/* -------------------------------------------------------------------------- */

/** The business header: first line of "From" is the business name, the rest its address lines. */
export function publicFreeInvoiceBusiness(record: Pick<PublicFreeInvoiceRecord, 'from'>): { name: string; address: string } {
  const lines = String(record.from || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  return { name: lines[0] || 'Your business', address: lines.slice(1).join('\n') };
}

/** The document in the main invoice PDF shape. Internal ids and token hashes are never included. */
export function publicFreeInvoicePdfDocument(record: PublicFreeInvoiceRecord): PdfDocument {
  const doc = record.document;
  const items = Array.isArray(doc.items) ? doc.items : [];
  return {
    number: typeof doc.number === 'string' && doc.number ? doc.number : undefined,
    date: doc.date,
    dueDate: doc.dueDate || doc.date,
    status: PUBLIC_FREE_INVOICE_PDF_STATUS,
    customerName: record.to,
    currency: doc.currency,
    amountCents: doc.amountCents,
    lineSumCents: doc.lineSumCents,
    discountCents: doc.discountCents,
    taxAmountCents: doc.taxAmountCents,
    taxRate: doc.taxRate,
    pricesIncludeTax: doc.pricesIncludeTax,
    taxBreakdown: doc.taxBreakdown,
    items: items.map(i => ({
      description: i.description,
      quantity: i.quantity,
      amountCents: i.amountCents,
    })),
  };
}

/** The PDF workspace for a public free invoice: no branding profile, no tax numbers, no payment QR. */
export function publicFreeInvoicePdfWorkspace(record: PublicFreeInvoiceRecord): PdfWorkspace {
  const business = publicFreeInvoiceBusiness(record);
  return {
    name: business.name,
    companyName: business.name,
    currency: record.document.currency,
    timezone: 'UTC',
    branding: {
      ...(business.address ? { address: business.address } : {}),
      showPaymentQr: false,
    },
  };
}

/** Generate the server PDF through the exact generator the main invoice PDF route uses. */
export async function renderPublicFreeInvoicePdf(record: PublicFreeInvoiceRecord, paper: PaperSize = 'a4'): Promise<Buffer> {
  return generateDocumentPdf('invoice', publicFreeInvoicePdfDocument(record), publicFreeInvoicePdfWorkspace(record), {
    language: 'en',
    paper,
  });
}

/* -------------------------------------------------------------------------- */
/* Email through the shared template, renderer and provider transport         */
/* -------------------------------------------------------------------------- */

export interface PublicFreeInvoiceEmailResult {
  sentAt: string;
  to: string;
  logRecorded: boolean;
}

const alreadyEmailed = (): PublicFreeInvoiceError =>
  new PublicFreeInvoiceError(409, 'This invoice has already been emailed. Save a new invoice to email it again.');
const capRefused = (): PublicFreeInvoiceError =>
  new PublicFreeInvoiceError(429, 'This invoice could not be emailed right now. Please try again later.');
const capUnavailable = (): PublicFreeInvoiceError =>
  new PublicFreeInvoiceError(503, 'Email sending is temporarily unavailable. Please try again later.');

/**
 * Daily caps for public free-invoice email reuse the shared PostgreSQL rate-limit store and fail
 * closed: if the counter cannot be incremented, the send is refused. Recipient and global refusals
 * share one status and message so the endpoint reveals nothing about the address or stored record.
 */
export async function checkPublicFreeInvoiceEmailCaps(
  db: Firestore,
  recipient: string,
  limits: PublicFreeInvoiceEmailLimits = {},
): Promise<void> {
  await reservePublicFreeInvoiceEmailCaps(db, recipient, limits);
}

async function reservePublicFreeInvoiceEmailCaps(
  db: Firestore,
  recipient: string,
  limits: PublicFreeInvoiceEmailLimits = {},
): Promise<() => Promise<void>> {
  const recipientDaily = limits.recipientDaily ?? PUBLIC_FREE_INVOICE_RECIPIENT_DAILY_LIMIT;
  const globalDaily = limits.globalDaily ?? PUBLIC_FREE_INVOICE_GLOBAL_DAILY_LIMIT;
  let recipientRefund: (() => Promise<void>) | undefined;
  try {
    const recipientLimiter = new SharedRateLimiter({
      keyPrefix: 'public-free-invoice-recipient',
      windowMs: PUBLIC_FREE_INVOICE_CAP_WINDOW_MS,
      max: recipientDaily,
    }, db);
    const recipientSlot = await recipientLimiter.checkAndIncrement(recipient, PUBLIC_FREE_INVOICE_CAP_SCOPE);
    if (!recipientSlot.allowed) throw capRefused();
    recipientRefund = () => recipientLimiter.refund(recipient, recipientSlot.resetTime, PUBLIC_FREE_INVOICE_CAP_SCOPE);
    const globalLimiter = new SharedRateLimiter({
      keyPrefix: 'public-free-invoice-global',
      windowMs: PUBLIC_FREE_INVOICE_CAP_WINDOW_MS,
      max: globalDaily,
    }, db);
    const globalSlot = await globalLimiter.checkAndIncrement('global', PUBLIC_FREE_INVOICE_CAP_SCOPE);
    if (!globalSlot.allowed) {
      await recipientRefund().catch(() => undefined);
      throw capRefused();
    }
    const globalRefund = () => globalLimiter.refund('global', globalSlot.resetTime, PUBLIC_FREE_INVOICE_CAP_SCOPE);
    return async () => {
      await Promise.allSettled([recipientRefund!(), globalRefund()]);
    };
  } catch (err) {
    if (err instanceof PublicFreeInvoiceError) throw err;
    throw capUnavailable();
  }
}

/** Atomically reserve the single email send for this record, so a concurrent retry cannot also send. */
async function claimPublicFreeInvoiceEmail(db: Firestore, recordId: string): Promise<void> {
  const ref = db.collection(PUBLIC_FREE_INVOICE_COLLECTION).doc(recordId);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const data = snap.data() as Partial<PublicFreeInvoiceRecord> | undefined;
    if (!snap.exists || !data) throw new PublicFreeInvoiceError(404, 'Invoice not found');
    if (Number(data.sendCount) >= 1 || data.lastEmailedAt) throw alreadyEmailed();
    tx.update(ref, { sendCount: 1 });
  });
}

async function releasePublicFreeInvoiceEmailClaim(db: Firestore, recordId: string): Promise<void> {
  const ref = db.collection(PUBLIC_FREE_INVOICE_COLLECTION).doc(recordId);
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const data = snap.data() as Partial<PublicFreeInvoiceRecord> | undefined;
    if (!snap.exists || !data || data.lastEmailedAt) return;
    tx.update(ref, { sendCount: 0 });
  });
}

/** The subject/text values for the shared invoice email template (same keys as main invoices). */
export function publicFreeInvoiceEmailContent(record: PublicFreeInvoiceRecord, pdfUrl: string) {
  const doc = record.document;
  const currency = String(doc.currency || '').toUpperCase();
  const business = publicFreeInvoiceBusiness(record);
  const amount = formatMoney(Number(doc.amountCents) || 0, currency);
  const values: TemplateValues = {
    company: business.name,
    customer: record.to,
    number: String(doc.number || 'Invoice'),
    amount,
    amount_due: amount,
    due_date: String(doc.dueDate || doc.date || ''),
    days_overdue: '0',
    link: pdfUrl,
  };
  const template = resolveTemplate('invoice');
  return renderEmail({ subject: template.subject, body: template.body }, values);
}

export function safePublicInvoiceFilename(record: PublicFreeInvoiceRecord): string {
  const base = String(record.document.number || 'invoice').replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 60) || 'invoice';
  return `invoice_${base}.pdf`;
}

/**
 * Email the saved public invoice to the customer address stored on the record. Uses the same
 * `resolveTemplate('invoice')` + `renderEmail` + `sendMail` + `generateDocumentPdf` stack as the
 * main invoice email (documentEmailService.emailInvoice), without its workspace/role/approval
 * write path because a public invoice has no workspace or accounting record.
 */
export async function sendPublicFreeInvoiceEmail(
  db: Firestore,
  token: string,
  baseUrl: string,
  now = new Date(),
  limits: PublicFreeInvoiceEmailLimits = {},
): Promise<PublicFreeInvoiceEmailResult> {
  const record = await findPublicFreeInvoice(db, token, now);
  if (!record) throw new PublicFreeInvoiceError(404, 'Invoice not found');
  const to = String(record.customerEmail || '').trim().toLowerCase();
  if (!isEmailShape(to)) {
    throw new PublicFreeInvoiceError(400, 'Add the customer\'s email address to the invoice, then save and email it.');
  }
  if (Number(record.sendCount) >= 1 || record.lastEmailedAt) throw alreadyEmailed();
  if (!isMailConfigured()) {
    throw new PublicFreeInvoiceError(503, 'Email sending is not set up yet. Download the PDF and send it yourself instead.');
  }
  if (await isSuppressed(db, to)) {
    throw new PublicFreeInvoiceError(409, 'That email address bounced or reported an earlier email as spam.');
  }
  const pdfUrl = `${trimEndChar(baseUrl, '/')}/api/v1/invoices/public/free/${encodeURIComponent(token)}/pdf`;
  const message = publicFreeInvoiceEmailContent(record, pdfUrl);
  const pdf = await renderPublicFreeInvoicePdf(record, 'a4');
  const refundCaps = await reservePublicFreeInvoiceEmailCaps(db, to, limits);
  try {
    await claimPublicFreeInvoiceEmail(db, record.id);
  } catch (err) {
    await refundCaps().catch(() => undefined);
    throw err;
  }
  try {
    await sendMail({
      to,
      subject: message.subject,
      html: message.html,
      text: message.text,
      attachments: [{ filename: safePublicInvoiceFilename(record), content: pdf, contentType: 'application/pdf' }],
    });
  } catch (err) {
    await Promise.allSettled([
      releasePublicFreeInvoiceEmailClaim(db, record.id),
      refundCaps(),
    ]);
    throw err;
  }
  const sentAt = new Date().toISOString();
  let logRecorded = true;
  try {
    await db.collection(PUBLIC_FREE_INVOICE_COLLECTION).doc(record.id).update({
      lastEmailedAt: sentAt,
      lastEmailedTo: to,
      sendCount: 1,
    });
  } catch {
    // The provider already accepted the message; report the send truthfully and flag the missing log.
    logRecorded = false;
  }
  return { sentAt, to, logRecorded };
}

/** Bounded cleanup for expired public records; called by the daily retention job. */
export async function purgeExpiredPublicFreeInvoices(db: Firestore, now = new Date(), limit = 100): Promise<number> {
  const snap = await db.collection(PUBLIC_FREE_INVOICE_COLLECTION)
    .where('expiresAt', '<=', now.toISOString()).limit(Math.max(1, Math.min(500, Math.trunc(limit)))).get();
  let removed = 0;
  for (const doc of snap.docs) {
    await db.collection(PUBLIC_FREE_INVOICE_COLLECTION).doc(doc.id).delete();
    removed += 1;
  }
  return removed;
}
