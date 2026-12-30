import { WRITERS, type CommandDefinition } from '../../../server/commands/types';
import { id200, optionalAny, optionalDict, optionalText, z } from '../../../lib/validation';
import { ledgerCreate, ledgerMark } from '../../../server/services/ledgerDoor';
import { FieldValue, isWorkspaceMemberData, type DocumentData, type Firestore, type Transaction as DbTransaction } from '../../../server/db/firestore';
import { TransactionValidator } from '../../../kernel/validation/TransactionValidator';
import { TransactionTemplates } from '../../../kernel/templates/TransactionTemplates';
import { linesWithOwnLabels } from '../../../lib/dimensionUtils';
import { getAbsoluteTotal, isPostable } from '../../../lib/txFilters';
import { lockMessage, postingLock, worldValuesOfEntry } from '../../../lib/periodLock';
import { HttpError } from '../../../server/auth/requestUser';
import { formatMoney } from '../../../lib/moneyFormat';
import { refusedLabels, refusedLabelsMessage } from '../../../lib/requiredLabels';
import { booksCurrency, bookCurrencyFrom } from '../../../lib/bookCurrency';
import { LedgerPostingError, prepareStockMoves } from '../../../server/services/cogsStockService';
import {
  CONSOLIDATION_ONLY_METADATA_KEY,
  DOCUMENT_LINK_KEYS,
  SERVER_OWNED_ENTRY_FIELDS,
  hasConsolidationOnlyMarker,
  isPostedConsolidationEntry,
} from '../../../server/services/ledgerEditGuards';
import { carriedLink, INTERCOMPANY_LINK_KEYS } from '../../reports/domain/intercompanyDeal';
import { LOAN_INSTALLMENT_KEY } from '../../../lib/loans';
import { OPENING_BALANCE_TYPE } from '../../../lib/openingBalances';
import type { Transaction } from '../../../types';
import {
  amendDifference,
  amendDifferenceLines,
  entryTypeAmendmentRefusal,
  isAmendmentEntry,
  isReversalEntry,
  type AmendDifference,
} from '../domain/amendEntry';

export const journalAmendInput = z.object({
  id: id200,
  requestedWorkspaceId: optionalText,
  reason: optionalAny,
  date: optionalText,
  reversalDate: optionalText,
  replacement: optionalDict,
  description: optionalText,
  payee: optionalText,
  vendor: optionalText,
  vendorId: optionalText,
  companyId: optionalText,
  company: optionalText,
  workspaceId: optionalText,
  currency: optionalText,
  exchangeRate: optionalAny,
  type: optionalText,
  status: optionalText,
  project: optionalText,
  reference: optionalText,
  lines: optionalAny,
  metadata: optionalDict,
}).passthrough();

type AmendInput = z.output<typeof journalAmendInput>;
export type JournalAmendResult = {
  originalId: string;
  reversal: Transaction;
  correction: Transaction;
  reason: string;
  amendedAt: string;
};
type AmendPlan = {
  origData: Transaction;
  targetWsId: string;
  reversalPayload: Transaction;
  correctionPayload: Transaction;
  reversalId: string;
  correctionId: string;
  diff: AmendDifference;
  currency: string;
  reason: string;
  amendedAt: string;
};

const SERVER_AMEND_METADATA_KEYS = new Set([
  'isReversal', 'reversesTxId', 'reversalReason', 'isCorrection', 'correctsTxId', 'correctionReason',
  'isAmendment', 'amendmentOf', 'amendsTxId', 'amendmentReversalId', 'amendmentCorrectedId',
  'amendmentReason', 'amendedBy', 'amendedAt', 'amendedByReversalId', 'amendedByCorrectionId',
  'reversalEventId', 'parentEventId', 'entryOrigin', 'isDeleted', 'deletedAt',
  'correctedBy', 'amendedByTxId', 'amendmentTransactionId',
]);
const SAFE_ORIGINAL_META_KEYS = [
  'confidence', 'vaultDocId', 'tags', 'note', 'category', 'source', 'batchId', 'project', 'department',
  'vendorId', 'vendorName', 'vendor', 'memo', 'notes',
];

type Snap = { exists: boolean; id?: string; data(): Record<string, unknown> | undefined; ref?: unknown };
async function readOne(handle: unknown, db: Firestore, ref: unknown): Promise<Snap> {
  if (handle) return await (handle as { get(r: unknown): Promise<Snap> }).get(ref);
  return await (ref as { get(): Promise<Snap> }).get();
}

async function readMany(handle: unknown, db: Firestore, refs: unknown[]): Promise<Snap[]> {
  if (refs.length === 0) return [];
  const getAll = (handle as { getAll?: (...args: unknown[]) => Promise<Snap[]> } | undefined)?.getAll;
  if (getAll) return await getAll.apply(handle, refs);
  return await Promise.all(refs.map(ref => (ref as { get(): Promise<Snap> }).get()));
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isoDay(value: unknown): string {
  return text(value).slice(0, 10);
}

function latestOf(candidates: Transaction[]): Transaction | undefined {
  return [...candidates].sort((a, b) => {
    const byCreated = String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    if (byCreated !== 0) return byCreated;
    const byDate = String(b.date || '').localeCompare(String(a.date || ''));
    if (byDate !== 0) return byDate;
    return String(b.id || '').localeCompare(String(a.id || ''));
  })[0];
}

function correctionCandidate(tx: Transaction, originalId: string): boolean {
  if (!tx || tx.id === originalId || isReversalEntry(tx)) return false;
  const meta = (tx.metadata || {}) as Record<string, unknown>;
  return meta.correctsTxId === originalId || meta.amendmentOf === originalId || meta.amendsTxId === originalId
    || (isAmendmentEntry(tx) && meta.correctsTxId === originalId);
}

function correctionLinesOf(input: AmendInput, overrides: Record<string, unknown>): unknown {
  if (Array.isArray(input.lines)) return input.lines;
  return overrides.lines;
}

function balancedOrThrow(lines: unknown, currency: string): Array<Record<string, unknown>> {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new HttpError('The corrected entry does not balance: it needs at least two lines, with debits equal to credits. Make debits equal credits before amending.', 400);
  }
  let debits = 0;
  let credits = 0;
  const cleaned: Array<Record<string, unknown>> = [];
  for (const raw of lines) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new HttpError('The corrected entry does not balance: every line needs an account and a whole-cent amount. Make debits equal credits before amending.', 400);
    }
    const line = { ...(raw as Record<string, unknown>) };
    if (typeof line.accountId !== 'string' || !line.accountId.trim()) {
      throw new HttpError('The corrected entry does not balance: every line needs an account. Choose an account on every line before amending.', 400);
    }
    if (typeof line.amountCents !== 'number' || !Number.isSafeInteger(line.amountCents)) {
      throw new HttpError('The corrected entry does not balance: every line needs a whole-cent amount. Make debits equal credits before amending.', 400);
    }
    if (line.amountCents > 0) debits += line.amountCents;
    else credits += -line.amountCents;
    cleaned.push(line);
  }
  if (debits !== credits || debits <= 0) {
    if (debits === 0 && credits === 0) {
      throw new HttpError('The corrected entry does not balance: it has no debit or credit amount. Add balanced lines before amending.', 400);
    }
    throw new HttpError(
      `The corrected entry does not balance: debits ${formatMoney(debits, currency)} and credits ${formatMoney(credits, currency)} differ by ${formatMoney(Math.abs(debits - credits), currency)}. Make debits equal credits before amending.`,
      400,
    );
  }
  return cleaned;
}

async function planAmend(
  ctx: { db: Firestore; workspaceId: string; user: { uid: string; admin?: boolean }; workspace: Record<string, unknown> },
  input: AmendInput,
  tx?: DbTransaction,
  requireReason = true,
): Promise<AmendPlan> {
  const db = ctx.db;
  const user = ctx.user;
  const storedReason = text(input.reason);
  if (requireReason && !storedReason) {
    throw new HttpError('A reason is required to amend an entry. Type why the entry is being corrected.', 400);
  }

  // 1. ALL READS UPFRONT
  const txRef = db.collection('transactions').doc(input.id);
  const origSnap = await readOne(tx, db, txRef);
  if (!origSnap.exists) throw new HttpError('Transaction not found', 404);
  const origRecord = (origSnap.data() || {}) as unknown as Transaction;
  const origData = { ...origRecord, id: origRecord.id || input.id };
  const targetWsId = origData.workspaceId || text(input.requestedWorkspaceId);
  if (!targetWsId) throw new HttpError('Corrupt transaction: missing workspaceId', 400);
  if (targetWsId !== ctx.workspaceId) {
    throw new HttpError('Workspace mismatch: transaction belongs to a different company, so it cannot be amended here.', 403);
  }
  if (input.requestedWorkspaceId && text(input.requestedWorkspaceId) !== origData.workspaceId) {
    throw new HttpError('Workspace mismatch: transaction belongs to a different company, so it cannot be amended here.', 403);
  }
  if (user.admin !== true && (user as { developerWorkspaceId?: string }).developerWorkspaceId && (user as { developerWorkspaceId?: string }).developerWorkspaceId !== targetWsId) {
    throw new HttpError(`Forbidden: API key is scoped strictly to workspace ${(user as { developerWorkspaceId?: string }).developerWorkspaceId}`, 403);
  }

  const wsDoc = await readOne(tx, db, db.collection('workspaces').doc(targetWsId));
  if (!wsDoc.exists) throw new HttpError('Workspace not found', 404);
  const wsData = wsDoc.data() || {};
  if (!isWorkspaceMemberData(wsData, user as never, targetWsId)) throw new HttpError('Not a member', 403);
  if (!isPostable(origData) && !isPostedConsolidationEntry(origData)) {
    throw new HttpError(`Transaction ${input.id} is not a posted entry and cannot be amended. Edit it while it is a draft, or post it first.`, 409);
  }
  if ((origData.status === 'certified' || origData.status === 'void') && !user.admin) {
    throw new HttpError(`Forbidden: Transaction ${input.id} status is locked (${origData.status}).`, 403);
  }

  // The original must be a hand journal entry, in an open period.
  const typeRefusal = entryTypeAmendmentRefusal(origData);
  if (typeRefusal) throw new HttpError(typeRefusal, 409);

  const origDate = isoDay(origData.date);
  const origLock = origDate ? postingLock(origDate, wsData as never, user.uid, worldValuesOfEntry(origData, wsData as never)) : null;
  if (origLock) {
    throw new HttpError(`Entry ${input.id} is in a locked period on ${origDate}: ${lockMessage(origDate, origLock)}. Reopen that period to amend it, or post a new journal entry in an open period.`, 409);
  }

  // Already amended, or already reversed: one amendment at a time, and point at the latest correction.
  const reversalIdFromOriginal = text((origData as { reversalEventId?: unknown }).reversalEventId);
  const originalRevisionRef = reversalIdFromOriginal ? db.collection('transactions').doc(reversalIdFromOriginal) : null;
  const declaredLatestIds = [
    (origData.metadata as Record<string, unknown> | undefined)?.correctedBy,
    (origData.metadata as Record<string, unknown> | undefined)?.amendedByTxId,
    (origData.metadata as Record<string, unknown> | undefined)?.amendmentCorrectedId,
    (origData.metadata as Record<string, unknown> | undefined)?.amendedBy,
  ].map(text).filter(Boolean);
  const declaredRefs = declaredLatestIds.map(id => db.collection('transactions').doc(id));
  const querySnaps = await Promise.all([
    readOne(tx, db, db.collection('transactions').where('workspaceId', '==', targetWsId).where('metadata.correctsTxId', '==', input.id)),
    readOne(tx, db, db.collection('transactions').where('workspaceId', '==', targetWsId).where('metadata.amendmentOf', '==', input.id)),
    readOne(tx, db, db.collection('transactions').where('workspaceId', '==', targetWsId).where('metadata.amendsTxId', '==', input.id)),
  ]);
  const queryDocs = querySnaps.flatMap(snap => ((snap as unknown as { docs?: Snap[] }).docs) || []);
  const extraSnaps = await readMany(tx, db, [
    ...(originalRevisionRef ? [originalRevisionRef] : []),
    ...declaredRefs,
  ]);
  const related = new Map<string, Transaction>();
  const addRelated = (snap: Snap | undefined, fallbackId?: string) => {
    if (!snap?.exists) return;
    const data = snap.data() as Transaction | undefined;
    if (!data || data.workspaceId !== targetWsId) return;
    const id = String(data.id || snap.id || fallbackId || '');
    if (!id || id === input.id) return;
    related.set(id, { ...data, id });
  };
  for (const snap of queryDocs) addRelated(snap, snap.id);
  for (const snap of extraSnaps) addRelated(snap, snap.id);
  const revisionDoc = reversalIdFromOriginal ? related.get(reversalIdFromOriginal) : undefined;
  const declaredFromRevision = text((revisionDoc?.metadata as Record<string, unknown> | undefined)?.amendmentCorrectedId);
  if (declaredFromRevision) {
    const correctedSnap = await readOne(tx, db, db.collection('transactions').doc(declaredFromRevision));
    addRelated(correctedSnap, declaredFromRevision);
  }
  const corrections = [...related.values()].filter(tx => correctionCandidate(tx, input.id));
  const latest = latestOf(corrections);
  if (latest) {
    throw new HttpError(
      `Entry ${input.id} was already amended by entry ${latest.id}. Only one amendment at a time is allowed; amend entry ${latest.id} instead.`,
      409,
    );
  }
  if ((origData.metadata as Record<string, unknown> | undefined)?.isAmended === true && !latest) {
    throw new HttpError(`Entry ${input.id} was already amended. Only one amendment at a time is allowed; amend the latest corrected entry instead.`, 409);
  }
  if (reversalIdFromOriginal) {
    throw new HttpError(
      `Entry ${input.id} was already reversed by entry ${reversalIdFromOriginal} and cannot be amended again. Amend the latest corrected entry instead, or post a new journal entry.`,
      409,
    );
  }

  // 2. BUILD BOTH ENTRIES IN MEMORY
  const overrides: Record<string, unknown> = { ...(input.replacement || {}) };
  for (const key of ['date', 'description', 'payee', 'vendor', 'vendorId', 'companyId', 'company', 'workspaceId',
    'currency', 'exchangeRate', 'type', 'status', 'project', 'reference', 'lines', 'metadata'] as const) {
    const value = (input as Record<string, unknown>)[key];
    if (value !== undefined) overrides[key] = value;
  }
  const overrideCompany = text(overrides.workspaceId) || text(overrides.companyId) || text(overrides.company);
  if (overrideCompany && overrideCompany !== targetWsId) {
    throw new HttpError('An entry cannot be amended into another company. Keep the amended copy in the same company as the original.', 409);
  }
  if (overrides.workspaceId !== undefined && overrides.workspaceId !== targetWsId) {
    throw new HttpError('An entry cannot be amended into another company. Keep the amended copy in the same company as the original.', 409);
  }

  const currency = bookCurrencyFrom({ currency: overrides.currency })
    || bookCurrencyFrom({ currency: origData.currency })
    || bookCurrencyFrom({ currency: wsData.currency })
    || booksCurrency(wsData as never);
  if (!currency) {
    throw new HttpError(`Entry ${input.id} records no currency and its workspace names none, so its corrected copy cannot say what its amounts are in.`, 409);
  }

  const corrDate = isoDay(overrides.date) || origDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(corrDate)) {
    throw new HttpError('The corrected entry needs a valid date (YYYY-MM-DD). Choose a date in an open period.', 400);
  }
  const revDate = isoDay(input.reversalDate) || origDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(revDate)) {
    throw new HttpError('The reversal needs a valid date (YYYY-MM-DD). Choose a date in an open period.', 400);
  }
  const correctedLines = balancedOrThrow(correctionLinesOf(input, overrides) ?? origData.lines, currency);

  const reversalId = db.collection('transactions').doc().id;
  const correctionId = db.collection('transactions').doc().id;
  const amendedAt = new Date().toISOString();
  const reason = storedReason || 'Preview only';

  const cleanOrigMeta: Record<string, unknown> = {};
  const origMeta = (origData.metadata || {}) as Record<string, unknown>;
  for (const key of SAFE_ORIGINAL_META_KEYS) if (key in origMeta) cleanOrigMeta[key] = origMeta[key];
  if (origMeta.type === OPENING_BALANCE_TYPE) cleanOrigMeta.type = OPENING_BALANCE_TYPE;
  if (hasConsolidationOnlyMarker(origData)) cleanOrigMeta[CONSOLIDATION_ONLY_METADATA_KEY] = true;

  const replacementMetaIn = (overrides.metadata && typeof overrides.metadata === 'object' && !Array.isArray(overrides.metadata))
    ? { ...(overrides.metadata as Record<string, unknown>) } : {};
  for (const key of SERVER_AMEND_METADATA_KEYS) delete replacementMetaIn[key];
  for (const key of [...DOCUMENT_LINK_KEYS, ...INTERCOMPANY_LINK_KEYS, CONSOLIDATION_ONLY_METADATA_KEY]) delete replacementMetaIn[key];
  if (Array.isArray(overrides.lines)) replacementMetaIn.__firstLine = 'ignore';
  delete replacementMetaIn.__firstLine;
  for (const key of ['loanId', LOAN_INSTALLMENT_KEY]) {
    if ((origMeta as Record<string, unknown>)[key] !== undefined) replacementMetaIn[key] = origMeta[key];
  }
  const correctedMetaBase: Record<string, unknown> = { ...cleanOrigMeta, ...replacementMetaIn };

  const reversalLines = TransactionTemplates.buildReversalLines(linesWithOwnLabels(origData), origData.description);
  const reversalPayload = {
    id: reversalId,
    workspaceId: targetWsId,
    uid: user.uid,
    date: revDate,
    description: `Reversal of ${origData.description || input.id} (amended: ${reason})`,
    totalAmountCents: origData.totalAmountCents,
    currency,
    originalCurrency: origData.originalCurrency,
    exchangeRate: origData.exchangeRate || 1,
    payee: origData.payee,
    status: 'completed',
    type: 'reversal',
    parentEventId: input.id,
    lines: reversalLines,
    metadata: {
      ...cleanOrigMeta,
      isReversal: true,
      reversesTxId: input.id,
      reversalReason: reason,
      isAmendment: true,
      amendmentOf: input.id,
      amendsTxId: input.id,
      amendmentCorrectedId: correctionId,
      amendmentReason: reason,
      amendedBy: user.uid,
      amendedAt,
    },
  } as unknown as Transaction;

  const correctedType = text(overrides.type) || origData.type || 'actual';
  if (correctedType === 'reversal' || correctedType === 'bank_import') {
    throw new HttpError(`The corrected copy cannot be a ${correctedType} entry. choose a journal entry type instead.`, 400);
  }
  const correctedPayee = overrides.payee !== undefined ? text(overrides.payee) || undefined
    : overrides.vendor !== undefined ? text(overrides.vendor) || undefined
      : origData.payee;
  const correctionPayload = {
    ...overrides,
    id: correctionId,
    workspaceId: targetWsId,
    uid: user.uid,
    date: corrDate,
    description: overrides.description !== undefined ? String(overrides.description) : (origData.description || ''),
    totalAmountCents: correctedLines.reduce((sum, line) => sum + Math.max(0, Number(line.amountCents) || 0), 0),
    currency,
    originalCurrency: overrides.originalCurrency !== undefined ? overrides.originalCurrency : origData.originalCurrency,
    exchangeRate: overrides.exchangeRate !== undefined ? overrides.exchangeRate : (origData.exchangeRate || 1),
    payee: correctedPayee,
    status: text(overrides.status) || 'completed',
    type: correctedType,
    parentEventId: input.id,
    lines: correctedLines,
    metadata: {
      ...correctedMetaBase,
      isCorrection: true,
      correctsTxId: input.id,
      isAmendment: true,
      amendmentOf: input.id,
      amendsTxId: input.id,
      amendmentReversalId: reversalId,
      amendmentReason: reason,
      amendedBy: user.uid,
      amendedAt,
    },
  } as unknown as Transaction;
  const mutableCorrection = correctionPayload as unknown as Record<string, unknown>;
  for (const key of ['reversedBy', 'reversalOf', ...SERVER_OWNED_ENTRY_FIELDS]) delete mutableCorrection[key];
  delete mutableCorrection.vendor;
  delete mutableCorrection.vendorId;
  delete mutableCorrection.companyId;
  delete mutableCorrection.company;
  delete mutableCorrection.loanId;

  // Corrected date must also be open.
  const corrLock = postingLock(corrDate, wsData as never, user.uid, worldValuesOfEntry(correctionPayload, wsData as never));
  if (corrLock) {
    throw new HttpError(`The corrected entry date ${corrDate} is in a locked period: ${lockMessage(corrDate, corrLock)}. Choose a date in an open period.`, 400);
  }
  const revLock = postingLock(revDate, wsData as never, user.uid, worldValuesOfEntry(origData, wsData as never));
  if (revLock) {
    throw new HttpError(`The reversal date ${revDate} is in a locked period: ${lockMessage(revDate, revLock)}. Choose a date in an open period.`, 400);
  }

  // Read all chart accounts for both entries.
  const accountIds = new Set<string>();
  for (const line of origData.lines || []) if (line?.accountId) accountIds.add(line.accountId);
  for (const line of correctedLines) if (typeof line.accountId === 'string') accountIds.add(line.accountId);
  const accMap = new Map<string, DocumentData>();
  if (accountIds.size > 0) {
    const accSnaps = await readMany(tx, db, [...accountIds].map(accountId => db.collection('chartAccounts').doc(accountId)));
    for (const snap of accSnaps) if (snap.exists) accMap.set(String(snap.id || ''), snap.data() || {});
  }
  const accountsForDiff = [...accMap.entries()].map(([id, data]) => ({ id, name: String(data.name || id) }));
  (correctionPayload.metadata as Record<string, unknown>) = {
    ...(correctionPayload.metadata as Record<string, unknown>),
    ...carriedLink(origData, correctedLines as never, accountId => accMap.get(accountId) as never),
  };

  // 3. VALIDATE BOTH BEFORE ANY WRITE — a failed second entry leaves nothing posted.
  const validatedReversal = await TransactionValidator.validateAndPrepare(reversalPayload, {
    db, workspaceId: targetWsId,
    user: { uid: user.uid, admin: user.admin },
    wsData: wsData as never,
    accountsMap: accMap,
  }, undefined, tx, { exactReversalOf: { ...origData, id: origData.id || input.id } });

  const validatedCorrection = await TransactionValidator.validateAndPrepare(correctionPayload, {
    db, workspaceId: targetWsId,
    user: { uid: user.uid, admin: user.admin },
    wsData: wsData as never,
    accountsMap: accMap,
  }, undefined, tx, { sameCashAs: origData });
  const missing = refusedLabels(validatedCorrection, wsData?.dimensions as never);
  if (missing.length > 0) throw new LedgerPostingError(400, refusedLabelsMessage(missing));

  const diff = amendDifference(origData, validatedCorrection, accountsForDiff, currency);
  return {
    origData, targetWsId, reversalPayload: validatedReversal, correctionPayload: validatedCorrection,
    reversalId, correctionId, diff, currency, reason: storedReason, amendedAt,
  };
}

export const journalAmendCommand: CommandDefinition<typeof journalAmendInput, JournalAmendResult> = {
  name: 'journal.amend', apiKeyScope: 'write:transactions', input: journalAmendInput, roles: WRITERS, allowPlatformAdmin: true,
  async handler(ctx, t, input) {
    const plan = await planAmend(ctx, input, t, true);
    const { db } = ctx;
    // All reads are done. Every write lands together, or the transaction rolls back and neither entry exists.
    const stock = await prepareStockMoves(db, t, plan.targetWsId, [plan.reversalPayload, plan.correctionPayload]);
    stock.apply();
    ledgerCreate(t, db.collection('transactions').doc(plan.reversalId), {
      ...plan.reversalPayload,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    ledgerMark(t, db.collection('transactions').doc(input.id), {
      reversalEventId: plan.reversalId,
      updatedAt: FieldValue.serverTimestamp(),
    });
    ledgerCreate(t, db.collection('transactions').doc(plan.correctionId), {
      ...plan.correctionPayload,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return {
      originalId: input.id,
      reversal: plan.reversalPayload,
      correction: plan.correctionPayload,
      reason: plan.reason,
      amendedAt: plan.amendedAt,
    };
  },
  async preview(ctx, input) {
    const plan = await planAmend(ctx, input, undefined, false);
    return {
      title: `Amend entry ${input.id}`,
      lines: [
        'Writes a reversal of the original and a corrected copy together in one step; the original is never edited in place.',
        ...amendDifferenceLines(plan.diff, plan.currency),
      ],
      accounts: plan.diff.netByAccount.map(effect => ({
        accountId: effect.accountId,
        accountName: effect.accountName,
        amountCents: effect.netCents,
        description: effect.netCents >= 0 ? 'Net debit effect' : 'Net credit effect',
      })),
    };
  },
  audit(input, result) {
    return {
      action: 'TRANSACTION_AMENDED',
      entityType: 'transaction',
      entityId: input.id,
      description: `Amended transaction [${input.id}] by reversal [${result.reversal.id}] and corrected entry [${result.correction.id}]. Reason: ${result.reason}.`,
      details: {
        originalId: input.id,
        reversalId: result.reversal.id,
        correctedId: result.correction.id,
        correctionId: result.correction.id,
        replacementId: result.correction.id,
        reason: result.reason,
        amendedBy: result.reversal.metadata?.amendedBy || null,
        amendedAt: result.amendedAt,
        originalTotalCents: result.reversal.totalAmountCents ?? null,
        correctedTotalCents: result.correction.totalAmountCents ?? null,
      },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Amend a posted hand-written journal entry by posting a linked reversal and corrected copy together in one atomic step; never edit a posted entry in place, and do not use this for payments, bank items or document postings.',
    example: { id: 'tx_123', reason: 'Wrong account and amount', date: '2026-12-01', description: 'Corrected supplies', lines: [{ accountId: 'acc_expense', amountCents: 1200 }, { accountId: 'acc_cash', amountCents: -1200 }] },
    refusals: [
      { code: 'ROLE_REQUIRED', when: 'The caller cannot edit entries.', next: 'Ask an owner, accountant or bookkeeper.' },
      { code: 'PERIOD_LOCKED', when: 'The original or the corrected copy is in a locked period.', next: 'Reopen the period first, then amend.' },
      { code: 'CONFLICT', when: 'The entry is already amended, is a reversal or amendment, or belongs to a payment, bank item or document.', next: 'Amend the latest corrected entry, or use the entry type’s own path.' },
      { code: 'INVALID_INPUT', when: 'The reason is missing or the corrected entry does not balance.', next: 'Type a reason and make debits equal credits.' },
    ],
  },
};
