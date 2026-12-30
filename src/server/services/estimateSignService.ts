import { workspaceIn } from '../db/oneSaving';
import { documentCompany } from './pdfService';
import crypto from 'crypto';
import type { DocumentData, Firestore, Transaction } from '../db/firestore';
import { BOOK_CURRENCY_MISSING, bookCurrencyFrom } from '../../lib/bookCurrency';
import { workspaceRole } from '../../lib/periodLock';
import { extrasOf, MAX_EXTRAS, withExtras } from '../../areas/sales/domain/quoteExtras';
import { SIGN_TOKEN, signatureProblem, signState, type EstimateSignature } from '../../lib/estimateSignature';
import { formatMoney as formatCurrency } from '../../lib/moneyFormat';
import { writeServerAuditLog } from './auditLogService';
import { notify } from './notificationService';
import { todayIn } from './postingContextLoader';

/**
 * Signing an estimate online (Y-20, src/lib/estimateSignature.ts). The bearer token is stored in a
 * server-only collection, never on the member-readable estimate document. Writers make the private
 * link; the public page reads the estimate by it, and the customer's signature is stamped here: who,
 * when, the address and the browser. The estimate becomes an order (status accepted, `orderedAt`),
 * an audit line is written and the people who keep the books are told. Nothing is posted: an order is
 * invoiced as before.
 */
export const ESTIMATE_SIGN_LINKS = 'estimateSignLinks';

interface EstimateSignLinkRecord {
  workspaceId: string;
  estimateId: string;
  token: string;
  tokenHash: string;
  createdBy: string;
  createdAt: string;
}

export const hashSigningToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

/** Stable server-only row for the one current signing link per estimate. */
export const estimateSignLinkId = (workspaceId: string, estimateId: string): string =>
  crypto.createHash('sha256').update(`${Buffer.byteLength(workspaceId, 'utf8')}:${workspaceId}${estimateId}`).digest('hex');

/**
 * The currency the signing page shows: the estimate's own, else the book's. A signing page that cannot
 * say what the amount is in is refused — a customer must never be asked to sign a $ amount on a book
 * kept in another currency.
 */
function signingCurrency(est: DocumentData, ws: DocumentData): string {
  const own = typeof est.currency === 'string' && est.currency ? est.currency : bookCurrencyFrom(ws);
  if (!own) throw new SignError(409, BOOK_CURRENCY_MISSING);
  return own;
}

export class SignError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const WRITERS = ['owner', 'accountant', 'bookkeeper'];

export async function createSignLink(
  db: Firestore,
  input: { workspaceId: string; estimateId: string; uid: string; email?: string },
  today?: string,
  outerTx?: Transaction,
): Promise<{ token: string }> {
  const work = async (t: Transaction): Promise<{ token: string }> => {
    const ws = await workspaceIn(db, t, input.workspaceId);
    if (!ws) throw new SignError(404, 'Workspace not found');
    if (!WRITERS.includes(workspaceRole(ws as never, input.uid))) throw new SignError(403, 'Only owners, accountants and bookkeepers ask customers to sign');
    const ref = db.collection('estimates').doc(input.estimateId);
    const est = (await t.get(ref)).data();
    if (!est || est.workspaceId !== input.workspaceId) throw new SignError(404, 'That estimate is not in this workspace');
    // asking the customer to sign is sending it: a quote starts as a draft, and nothing else in the app moves it on
    const draft = est.status === 'draft';
    const day = today ?? todayIn(typeof ws.timezone === 'string' ? ws.timezone : undefined);
    const state = signState(draft ? { ...est, status: 'sent' } : est, day);
    if (state === 'signed') throw new SignError(409, 'This estimate is already accepted');
    if (state !== 'open') throw new SignError(409, state === 'expired' ? 'This estimate has expired: give it a later date first.' : 'This estimate can no longer be accepted');

    const linkRef = db.collection(ESTIMATE_SIGN_LINKS).doc(estimateSignLinkId(input.workspaceId, input.estimateId));
    const existing = (await t.get(linkRef)).data() as Partial<EstimateSignLinkRecord> | undefined;
    if (existing
      && existing.workspaceId === input.workspaceId
      && existing.estimateId === input.estimateId
      && typeof existing.token === 'string'
      && SIGN_TOKEN.test(existing.token)
      && existing.tokenHash === hashSigningToken(existing.token)
      && typeof existing.createdBy === 'string'
      && WRITERS.includes(workspaceRole(ws as never, existing.createdBy))) {
      if (draft) t.update(ref, { status: 'sent', updatedAt: new Date().toISOString() });
      return { token: existing.token };
    }

    const token = `es_${crypto.randomBytes(24).toString('hex')}`;
    const record: EstimateSignLinkRecord = {
      workspaceId: input.workspaceId,
      estimateId: input.estimateId,
      token,
      tokenHash: hashSigningToken(token),
      createdBy: input.uid,
      createdAt: new Date().toISOString(),
    };
    t.set(linkRef, record);
    if (draft) t.update(ref, { status: 'sent', updatedAt: record.createdAt });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'ESTIMATE_SIGN_LINK', entityType: 'estimates', entityId: input.estimateId,
      details: { description: `Made the signing link of estimate ${String(est.number || input.estimateId)}` },
    }, { db, tx: t });
    return { token };
  };
  return outerTx ? work(outerTx) : db.runTransaction(work);
}

async function byToken(db: Firestore, token: string) {
  if (!SIGN_TOKEN.test(token)) return null;
  const snap = await db.collection(ESTIMATE_SIGN_LINKS).where('tokenHash', '==', hashSigningToken(token)).limit(1).get();
  const doc = snap.docs[0];
  if (!doc) return null;
  const link = doc.data() as Partial<EstimateSignLinkRecord>;
  if (link.token !== token || link.tokenHash !== hashSigningToken(token) || !link.workspaceId || !link.estimateId) return null;
  return { ref: doc.ref, link };
}

/** The offer as the signing page shows it: what the customer agrees to. */
function offerOf(est: Record<string, unknown>, ws: Record<string, unknown>) {
  const lines = Array.isArray(est.lines) ? est.lines as Array<Record<string, unknown>> : [];
  return {
    number: String(est.number || ''),
    date: String(est.date || '').slice(0, 10),
    expiryDate: est.expiryDate ? String(est.expiryDate).slice(0, 10) : '',
    customerName: String(est.customerName || ''),
    currency: signingCurrency(est, ws),
    lines: lines.slice(0, 500 + MAX_EXTRAS).map((l, i) => ({ key: `line-${i + 1}`, description: String(l.description || ''), quantity: Number(l.quantity) || 0, amountCents: Number(l.amountCents) || 0 })),
    extras: extrasOf(est).map(l => ({ key: l.key, description: String(l.description || ''), quantity: Number(l.quantity) || 0, amountCents: Number(l.amountCents) || 0 })),
    coverLetter: typeof est.coverLetter === 'string' ? est.coverLetter.slice(0, 4000) : '',
    taxCents: Number(est.taxAmountCents) || 0,
    amountCents: Number(est.amountCents) || 0,
    notes: typeof est.notes === 'string' ? est.notes.slice(0, 2000) : '',
  };
}
/** A mark of all of it: the page sends it back, so nobody signs words or lines they did not read. */
const markOf = (offer: ReturnType<typeof offerOf>): string => crypto.createHash('sha256').update(JSON.stringify(offer)).digest('hex').slice(0, 32);

/** What the customer sees on the signing page; null for a link that is not valid. */
export async function signView(db: Firestore, token: string, today?: string) {
  const found = await byToken(db, token);
  if (!found) return null;
  const { link } = found;
  const [estimateSnap, workspaceSnap] = await Promise.all([
    db.collection('estimates').doc(link.estimateId).get(),
    db.collection('workspaces').doc(link.workspaceId).get(),
  ]);
  const est = estimateSnap.data();
  const ws = workspaceSnap.data();
  if (!est || est.workspaceId !== link.workspaceId || !ws) return null;
  // A link stops revealing the estimate as soon as the person who made it loses the writer role.
  // A remaining writer can request a replacement, which rotates the old bearer token out.
  if (!link.createdBy || !WRITERS.includes(workspaceRole(ws as never, link.createdBy))) return null;
  const offer = offerOf(est, ws);
  const day = today ?? todayIn(typeof ws.timezone === 'string' ? ws.timezone : undefined);
  const signature = est.signature as EstimateSignature | undefined;
  return {
    company: documentCompany(est, ws),
    ...offer,
    terms: markOf(offer),
    state: signState(est, day),
    ...(signature ? { signedBy: signature.name, signedAt: signature.signedAt } : {}),
  };
}

export async function signEstimate(db: Firestore, token: string, input: { name?: unknown; agree?: unknown; extras?: unknown; totalCents?: unknown; terms?: unknown }, evidence: { ip?: string; userAgent?: string }, today?: string) {
  const problem = signatureProblem(input);
  if (problem) throw new SignError(400, problem);
  const chosen = Array.isArray(input.extras) ? input.extras.slice(0, MAX_EXTRAS).map(String) : [];
  // Refuse malformed bearer tokens before opening a database transaction. Unknown-format tokens have
  // the same public answer as an unknown link, even when the database is temporarily unavailable.
  const found = await byToken(db, token);
  if (!found) throw new SignError(404, 'This link is not valid any more. Ask for a new one.');
  const result = await db.runTransaction(async t => {
    const link = (await t.get(found.ref)).data() as Partial<EstimateSignLinkRecord> | undefined;
    if (!link || link.token !== token || link.tokenHash !== hashSigningToken(token)
      || !link.workspaceId || !link.estimateId || !link.createdBy) {
      throw new SignError(404, 'This link is not valid any more. Ask for a new one.');
    }
    const estRef = db.collection('estimates').doc(link.estimateId);
    const est = (await t.get(estRef)).data();
    if (!est || est.workspaceId !== link.workspaceId) throw new SignError(404, 'This link is not valid any more. Ask for a new one.');
    const ws = (await t.get(db.collection('workspaces').doc(link.workspaceId))).data() || {};
    if (!WRITERS.includes(workspaceRole(ws as never, link.createdBy))) {
      throw new SignError(403, 'This signing link is no longer valid. Ask for a new one.');
    }
    const day = today ?? todayIn(typeof ws.timezone === 'string' ? ws.timezone : undefined);
    const state = signState(est, day);
    if (state === 'signed') throw new SignError(409, 'This estimate is already accepted');
    if (state !== 'open') throw new SignError(409, state === 'expired' ? 'This estimate has expired. Ask for a new one.' : 'This estimate can no longer be accepted');
    const agreed = withExtras(est, chosen);
    // the customer signs what the page showed them: when the quote was changed after they opened it, they read it again
    if (!agreed) {
      throw new SignError(409, 'This estimate was changed after you opened it: the extras field is not what the page offered. Open the page again, read it and sign.');
    }
    if (input.totalCents === undefined ? chosen.length > 0 : input.totalCents !== agreed.amountCents) {
      throw new SignError(409, 'This estimate was changed after you opened it: the totalCents field does not match the extras you chose. Open the page again, read it and sign.');
    }
    if (input.terms === undefined || input.terms !== markOf(offerOf(est, ws))) {
      throw new SignError(409, 'This estimate was changed after you opened it: the terms field does not match what you read. Open the page again, read it and sign.');
    }
    const now = new Date().toISOString();
    const signature: EstimateSignature = {
      name: String(input.name).trim(), signedAt: now,
      ...(evidence.ip ? { ip: evidence.ip.slice(0, 64) } : {}),
      ...(evidence.userAgent ? { userAgent: evidence.userAgent.slice(0, 300) } : {}),
    };
    t.update(estRef, { signature, status: 'accepted', orderedAt: now, orderedBy: 'customer', updatedAt: now, ...(chosen.length ? agreed : {}) });
    const number = String(est.number || link.estimateId);
    await writeServerAuditLog({
      workspaceId: link.workspaceId, uid: 'customer', email: '', action: 'ESTIMATE_SIGNED', entityType: 'estimates', entityId: link.estimateId,
      details: { description: `${signature.name} signed estimate ${number} online${chosen.length ? `, with ${chosen.length} optional extras` : ''}${signature.ip ? ` from ${signature.ip}` : ''}` },
    }, { db, tx: t });
    return { workspaceId: link.workspaceId, estimateId: link.estimateId, number, customer: String(est.customerName || 'The customer'), amount: formatCurrency(agreed.amountCents, signingCurrency(est, ws)), signature };
  });
  await notify(db, {
    workspaceId: result.workspaceId, kind: 'estimate.signed', title: `${result.customer} accepted estimate ${result.number}`,
    message: `Signed online by ${result.signature.name} for ${result.amount}. It is now an order, ready to invoice.`,
    eventKey: `estimate-signed:${result.estimateId}`,
    recordId: result.estimateId,
  });
  return { signedBy: result.signature.name, signedAt: result.signature.signedAt };
}
