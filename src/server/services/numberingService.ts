import { workspaceIn } from '../db/oneSaving';
import crypto from 'crypto';
import type { DocumentData, Firestore, Transaction } from '../db/firestore';
import { formatTzDate } from '../../lib/calendarDate';
import { workspaceRole } from '../../lib/periodLock';
import { BASE_LANGUAGE, isLanguage, localized, type Language } from '../../locales/config';

/**
 * Document numbers (BA-07, A-131): series per document type, and optionally per entity (label)
 * and per language (`LANGUAGES`) — prefix, next number, digits — allocated in a database
 * transaction (no gaps, no duplicates). Owners and accountants may change a series; the next
 * number must be above every number already used with that prefix across the workspace.
 */

export type NumberedType = 'invoice' | 'bill' | 'estimate' | 'creditNote' | 'vendorCredit' | 'payment';
export type NumberingLanguage = Language;

export interface NumberingScope {
  entityId?: string;
  language?: NumberingLanguage;
}

export const NUMBERED_TYPES: readonly NumberedType[] = ['invoice', 'bill', 'estimate', 'creditNote', 'vendorCredit', 'payment'];
const COLLECTION: Record<NumberedType, string> = { invoice: 'invoices', bill: 'bills', estimate: 'estimates', creditNote: 'creditNotes', vendorCredit: 'vendorCredits', payment: 'payments' };
const LEGACY: Record<NumberedType, [string, string]> = {
  invoice: ['invoicePrefix', 'invoiceNextNumber'], bill: ['billPrefix', 'billNextNumber'], estimate: 'estimatePrefix,estimateNextNumber'.split(',') as [string, string],
  creditNote: ['creditNotePrefix', 'creditNoteNextNumber'], vendorCredit: ['vendorCreditPrefix', 'vendorCreditNextNumber'],
  payment: ['paymentPrefix', 'paymentNextNumber'],
};
const PREFIX: Record<NumberedType, string> = { invoice: 'INV', bill: 'BIL', estimate: 'EST', creditNote: 'CN', vendorCredit: 'VC', payment: 'PMT' };
const HE_PREFIX: Record<NumberedType, string> = { invoice: 'חש', bill: 'ספק', estimate: 'הצ', creditNote: 'זכ', vendorCredit: 'זס', payment: 'קב' };

export interface Series { prefix: string; nextNumber: number; padding: number }

export class NumberingError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
    this.name = 'NumberingError';
  }
}

export function normalizeNumberingScope(scope?: NumberingScope): { entityId?: string; language?: NumberingLanguage } {
  const rawEntity = typeof scope?.entityId === 'string' ? scope.entityId.trim() : '';
  const entityId = rawEntity ? rawEntity : undefined;
  const language = isLanguage(scope?.language) ? scope.language : undefined;
  return {
    ...(entityId ? { entityId } : {}),
    ...(language ? { language } : {}),
  };
}

export function numberingSeriesKey(type: NumberedType, scope?: NumberingScope): string {
  const clean = normalizeNumberingScope(scope);
  if (!clean.entityId && !clean.language) return type;
  return `${type}${clean.entityId ? `__e_${encodeURIComponent(clean.entityId)}` : ''}${clean.language ? `__l_${clean.language}` : ''}`;
}

export function numberingDocId(workspaceId: string, type: NumberedType, scope?: NumberingScope): string {
  return `${workspaceId}_${numberingSeriesKey(type, scope)}`;
}

export const defaultPrefix = (type: NumberedType, today: string, scope?: NumberingScope): string => {
  const clean = normalizeNumberingScope(scope);
  const code = localized({ en: PREFIX[type], he: HE_PREFIX[type] }, clean.language ?? BASE_LANGUAGE);
  const year = today.slice(0, 4);
  if (!clean.entityId) return clean.language
    ? localized({ en: `EN-${code}-${year}-`, he: `${code}-${year}-` }, clean.language)
    : `${code}-${year}-`;
  const slug = clean.entityId.replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 8);
  const candidate = slug ? `${code}-${slug}-${year}-` : `${code}-${year}-`;
  if (slug && slug === clean.entityId && candidate.length <= 20) return candidate;
  // Stripped, truncated, or overlong entityIds get a deterministic short hash so distinct entities
  // never collapse onto the unscoped prefix or onto each other's truncated prefix.
  const digest = crypto.createHash('sha256').update(clean.entityId).digest('hex').slice(0, 4).toUpperCase();
  const maxSlug = Math.max(0, 20 - code.length - year.length - 8);
  const shortSlug = slug.slice(0, maxSlug);
  return shortSlug ? `${code}-${shortSlug}-${digest}-${year}-` : `${code}-${digest}-${year}-`;
};

export const formatDocumentNumber = (s: Series, n = s.nextNumber) => `${s.prefix}${String(n).padStart(s.padding, '0')}`;

/**
 * The series in effect: the numberingSeries record, else the workspace's numberingSeries field
 * (or its older flat fields for unscoped series), else the default (this year in the prefix, 4 digits, from 1).
 */
export function resolveSeries(
  type: NumberedType,
  stored: DocumentData | undefined,
  workspace: DocumentData | undefined,
  today: string,
  scope?: NumberingScope,
): Series {
  const clean = normalizeNumberingScope(scope);
  const key = numberingSeriesKey(type, clean);
  const fallback = defaultPrefix(type, today, clean);
  if (stored) return { prefix: stored.prefix ?? fallback, nextNumber: stored.nextNumber ?? 1, padding: stored.padding ?? 4 };
  const ns = (workspace?.numberingSeries || {}) as DocumentData;
  if (ns[key] && typeof ns[key] === 'object') {
    return { prefix: ns[key].prefix ?? fallback, nextNumber: ns[key].nextNumber ?? 1, padding: ns[key].padding ?? 4 };
  }
  if (!clean.entityId && !clean.language) {
    if (ns[type] && typeof ns[type] === 'object') return { prefix: ns[type].prefix ?? fallback, nextNumber: ns[type].nextNumber ?? 1, padding: ns[type].padding ?? 4 };
    const [p, n] = LEGACY[type];
    return { prefix: ns[p] || fallback, nextNumber: ns[n] || 1, padding: 4 };
  }
  return { prefix: fallback, nextNumber: 1, padding: 4 };
}

/** Next number of a series, in one database transaction. */
export async function allocateNextNumber(
  db: Firestore,
  workspaceId: string,
  type: NumberedType,
  today: string = formatTzDate(new Date()),
  scope?: NumberingScope,
): Promise<string> {
  return db.runTransaction(tx => allocateInTransaction(db, tx, workspaceId, type, today, scope));
}

/** Next number of a series inside a transaction the caller already runs (a payment takes its number with it). */
export async function allocateInTransaction(
  db: Firestore,
  tx: Transaction,
  workspaceId: string,
  type: NumberedType,
  today: string = formatTzDate(new Date()),
  scope?: NumberingScope,
): Promise<string> {
  return (await allocateSeveralInTransaction(db, tx, workspaceId, type, 1, today, scope))[0];
}

/** A number (or numbers) read from the series without writing: the caller applies `commit(tx)` after its own reads. */
export interface NumberPlan {
  numbers: string[];
  commit: (tx: Transaction) => void;
}

/**
 * Read phase of taking numbers: every read of the series, the workspace and the collection is done here.
 * `commit(tx)` queues the single counter write. A command that composes another command's write in the
 * same transaction (the CRM deal → invoice conversion) must finish all reads before the first write, so it
 * reads the numbers here, lets the composed command write, and then calls `commit(tx)`.
 */
export async function planNumbersInTransaction(
  db: Firestore,
  tx: Transaction,
  workspaceId: string,
  type: NumberedType,
  count: number,
  today: string = formatTzDate(new Date()),
  scope?: NumberingScope,
): Promise<NumberPlan> {
  if (count < 1) return { numbers: [], commit: () => {} };
  const clean = normalizeNumberingScope(scope);
  const nsDocRef = db.collection('numberingSeries').doc(numberingDocId(workspaceId, type, clean));
  // Single where() filter keeps lightweight transactional test stubs compatible while still scoping to the workspace.
  const [nsSnap, allSeriesSnap] = await Promise.all([
    tx.get(nsDocRef),
    tx.get(db.collection('numberingSeries').where('workspaceId', '==', workspaceId)),
  ]);
  const peerNextFor = (prefix: string) => allSeriesSnap.docs.reduce((max, d) => {
    const data = d.data() || {};
    if (d.id !== nsDocRef.id && data.type === type && data.prefix === prefix && typeof data.nextNumber === 'number') {
      return Math.max(max, data.nextNumber);
    }
    return max;
  }, 0);
  const now = new Date().toISOString();
  if (nsSnap.exists) {
    const baseSeries = resolveSeries(type, nsSnap.data() || {}, undefined, today, clean);
    let series = await firstFree(db, tx, workspaceId, type, { ...baseSeries, nextNumber: Math.max(baseSeries.nextNumber, peerNextFor(baseSeries.prefix)) });
    const numbers = [formatDocumentNumber(series)];
    while (numbers.length < count) {
      series = await firstFree(db, tx, workspaceId, type, { ...series, nextNumber: series.nextNumber + 1 });
      numbers.push(formatDocumentNumber(series));
    }
    return { numbers, commit: t => { t.update(nsDocRef, { nextNumber: series.nextNumber + 1, updatedAt: now }); } };
  }
  const [wsSnap, docsSnap] = await Promise.all([
    tx.get(db.collection('workspaces').doc(workspaceId)),
    tx.get(db.collection(COLLECTION[type]).where('workspaceId', '==', workspaceId)),
  ]);
  const baseSeries = resolveSeries(type, undefined, wsSnap.exists ? wsSnap.data() || {} : {}, today, clean);
  const used = highestUsed(docsSnap.docs.map(d => d.data().number), baseSeries.prefix);
  const series: Series = { ...baseSeries, nextNumber: Math.max(baseSeries.nextNumber, used + 1, peerNextFor(baseSeries.prefix)) };
  const numbers = Array.from({ length: count }, (_, i) => formatDocumentNumber(series, series.nextNumber + i));
  return {
    numbers,
    commit: t => {
      t.set(nsDocRef, {
        workspaceId,
        type,
        ...(clean.entityId ? { entityId: clean.entityId } : {}),
        ...(clean.language ? { language: clean.language } : {}),
        ...series,
        nextNumber: series.nextNumber + count,
        createdAt: now,
        updatedAt: now,
      });
    },
  };
}

/** The next number of a series without consuming it (for a plain refusal that says which number is free). */
export async function peekNextNumberInTransaction(
  db: Firestore,
  tx: Transaction,
  workspaceId: string,
  type: NumberedType,
  today: string = formatTzDate(new Date()),
  scope?: NumberingScope,
): Promise<string> {
  const plan = await planNumbersInTransaction(db, tx, workspaceId, type, 1, today, scope);
  return plan.numbers[0];
}

/** The next `count` numbers of a series, taken together: a transaction cannot take them one by one, its second read would come after its first write. */
export async function allocateSeveralInTransaction(
  db: Firestore,
  tx: Transaction,
  workspaceId: string,
  type: NumberedType,
  count: number,
  today: string = formatTzDate(new Date()),
  scope?: NumberingScope,
): Promise<string[]> {
  const plan = await planNumbersInTransaction(db, tx, workspaceId, type, count, today, scope);
  plan.commit(tx);
  return plan.numbers;
}

/** The numbers already used with this prefix, as numbers (`INV-0008` and `INV-8` are both 8). */
function usedWith(numbers: unknown[], prefix: string): number[] {
  return numbers
    .filter((value): value is string => typeof value === 'string' && value.startsWith(prefix))
    .map(value => value.slice(prefix.length))
    .filter(rest => /^\d+$/.test(rest))
    .map(Number);
}

/** The highest number already used with this prefix (0 when none), from the documents themselves. */
export function highestUsed(numbers: unknown[], prefix: string): number {
  return usedWith(numbers, prefix).reduce((max, value) => Math.max(max, value), 0);
}

/** How many numbers are looked up at once. */
const LOOK_AHEAD = 20;

/**
 * The series at its first number that no document has: somebody may have typed a number ahead of the series, or brought
 * documents in from another program. Only the numbers that are taken are stepped over, so the series has no other gap.
 */
async function firstFree(db: Firestore, tx: Transaction, workspaceId: string, type: NumberedType, series: Series): Promise<Series> {
  for (let from = series.nextNumber; ; from += LOOK_AHEAD) {
    const ahead = Array.from({ length: LOOK_AHEAD }, (_, i) => from + i);
    // a person may leave out the zeros in front
    const written = ahead.flatMap(nextNumber => [formatDocumentNumber({ ...series, nextNumber }), `${series.prefix}${nextNumber}`]);
    const taken = await tx.get(db.collection(COLLECTION[type]).where('workspaceId', '==', workspaceId).where('number', 'in', [...new Set(written)]));
    const used = new Set(usedWith(taken.docs.map(d => d.data().number), series.prefix));
    const free = ahead.find(nextNumber => !used.has(nextNumber));
    if (free !== undefined) return { ...series, nextNumber: free };
  }
}

export async function usedDocumentNumbers(db: Firestore, workspaceId: string, type: NumberedType): Promise<unknown[]> {
  const snap = await db.collection(COLLECTION[type]).where('workspaceId', '==', workspaceId).get();
  return snap.docs.map(d => d.data().number);
}

export interface NumberingView extends Series {
  type: NumberedType;
  entityId?: string;
  language?: NumberingLanguage;
  next: string;
  highestUsed: number;
}

export async function readNumbering(
  db: Firestore,
  workspaceId: string,
  today: string = formatTzDate(new Date()),
  scope?: NumberingScope,
): Promise<NumberingView[]> {
  const clean = normalizeNumberingScope(scope);
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data();
  return Promise.all(NUMBERED_TYPES.map(async type => {
    const stored = (await db.collection('numberingSeries').doc(numberingDocId(workspaceId, type, clean)).get()).data();
    const series = resolveSeries(type, stored, workspace, today, clean);
    return {
      type,
      ...(clean.entityId ? { entityId: clean.entityId } : {}),
      ...(clean.language ? { language: clean.language } : {}),
      ...series,
      next: formatDocumentNumber(series),
      highestUsed: highestUsed(await usedDocumentNumbers(db, workspaceId, type), series.prefix),
    };
  }));
}

export interface NumberingUpdate extends Series, NumberingScope {
  workspaceId: string;
  uid: string;
  email?: string;
  type: NumberedType;
}

export interface NumberingUpdateResult {
  before: Series;
  previousHighestUsed: number;
  series: NumberingView;
}

/** Apply a series change inside the command runner's transaction, without writing a second audit entry. */
export async function updateNumberingInTransaction(
  db: Firestore,
  tx: Transaction,
  input: NumberingUpdate,
  today: string = formatTzDate(new Date()),
): Promise<NumberingUpdateResult> {
  const clean = normalizeNumberingScope(input);
  const ref = db.collection('numberingSeries').doc(numberingDocId(input.workspaceId, input.type, clean));
  const workspace = await workspaceIn(db, tx, input.workspaceId);
  if (!workspace) throw new NumberingError(404, 'Workspace not found', 'WORKSPACE_NOT_FOUND');
  if (!['owner', 'accountant'].includes(workspaceRole(workspace, input.uid))) {
    throw new NumberingError(403, 'Only owners and accountants change document numbers', 'ROLE_REQUIRED');
  }

  const snap = await tx.get(db.collection(COLLECTION[input.type]).where('workspaceId', '==', input.workspaceId));
  const usedNumbers = snap.docs.map(doc => doc.data().number);
  const highestForNewPrefix = highestUsed(usedNumbers, input.prefix);
  const series: Series = { prefix: input.prefix, nextNumber: input.nextNumber, padding: input.padding };
  if (input.nextNumber <= highestForNewPrefix) {
    throw new NumberingError(
      400,
      `${formatDocumentNumber(series, highestForNewPrefix)} is already used: start at ${highestForNewPrefix + 1} or higher`,
      'NUMBER_ALREADY_USED',
    );
  }

  const before = resolveSeries(input.type, (await tx.get(ref)).data(), workspace, today, clean);
  const now = new Date().toISOString();
  tx.set(
    ref,
    {
      workspaceId: input.workspaceId,
      type: input.type,
      ...(clean.entityId ? { entityId: clean.entityId } : {}),
      ...(clean.language ? { language: clean.language } : {}),
      ...series,
      updatedAt: now,
    },
    { merge: true },
  );
  return {
    before,
    previousHighestUsed: highestUsed(usedNumbers, before.prefix),
    series: {
      type: input.type,
      ...(clean.entityId ? { entityId: clean.entityId } : {}),
      ...(clean.language ? { language: clean.language } : {}),
      ...series,
      next: formatDocumentNumber(series),
      highestUsed: highestForNewPrefix,
    },
  };
}

export function numberingAuditSummary(
  input: Pick<NumberingUpdate, 'type' | 'prefix' | 'nextNumber' | 'padding' | 'entityId' | 'language'>,
  result: NumberingUpdateResult,
) {
  const clean = normalizeNumberingScope(input);
  const key = numberingSeriesKey(input.type, clean);
  const after: Series = { prefix: input.prefix, nextNumber: input.nextNumber, padding: input.padding };
  const scopeNote = [
    clean.entityId ? `entity ${clean.entityId}` : '',
    clean.language ? `lang ${clean.language}` : '',
  ].filter(Boolean).join(', ');
  return {
    action: 'NUMBERING_CHANGED',
    entityType: 'numberingSeries',
    entityId: key,
    description: `${input.type}${scopeNote ? ` (${scopeNote})` : ''} numbers: next ${formatDocumentNumber(result.before)} → ${formatDocumentNumber(after)}`,
    details: {
      before: result.before,
      after,
      ...(clean.entityId ? { entityId: clean.entityId } : {}),
      ...(clean.language ? { language: clean.language } : {}),
    },
  };
}
