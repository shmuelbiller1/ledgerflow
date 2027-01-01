import { canonicalLineDimensions, entryWithLabelKeys } from '../../lib/canonicalLineDimensions';
import { linesWithOwnLabels } from '../../lib/dimensionUtils';
import { isDeepStrictEqual } from 'node:util';
import { Transaction, type ChartAccount, type DimensionDefinition } from '../../types';
import { DoubleEntryValidator, PostingInputError } from './DoubleEntryValidator';
import { getDb, type Firestore } from '../../server/db/firestore';
import { TransactionSchema } from '../../schemas';
import { getAbsoluteTotal } from '../../lib/txFilters';
import { holdsMoney } from '../../lib/accountUtils';
import { UNNAMED_BOOKS_CURRENCY } from '../../lib/currencyMinorUnits';
import { SecurityService } from '../../services/securityService';
import { lockMessage, postingLock, worldValuesOfEntry } from '../../lib/periodLock';
import { lineAmount, settleHomeCurrency } from '../../lib/txFilters';
import { certifyRefusal } from '../../server/services/ledgerEditGuards';
import { enforcedDimensions, labelRoleProblems } from '../../lib/labelRoles';
import { companyBalanceGaps, companyBalanceRefusal, companyAxisId, settleCompanyRounding } from '../../areas/accounting/domain/companyBooks';
import { hasPlatformAdminOverride } from '../../areas/platform/server/platformAdminDirectory';
import { isExpenseAccount } from '../../lib/txFilters';
import { journalLineVendorPlacementProblem, lineVendorIds, missingPartyProblem } from '../../areas/accounting/domain/entryInputGuards';

export interface ValidationAccount {
  workspaceId?: string;
  name?: string;
  type?: string;
  category?: string;
  subtype?: string;
  role?: string;
  currency?: string;
}

export interface ValidationContext {
  workspaceId: string;
  user: import('../../areas/platform/server/platformAdminDirectory').DirectoryAdminUser;
  wsData: import("../../lib/periodLock").PeriodLockSettings | undefined;
  db?: Firestore;
  accountsMap?: Map<string, ValidationAccount | undefined>;
}

const TRANSFER_CURRENCY_REFUSAL = 'The two cash accounts use different currencies, so the transfer was refused. No exchange rate is guessed, and nothing was saved.';

/** Only what the server has verified is exempt: an explicit opening-balance call, an exact reversal of the saved original, or voiding a saved entry. */
function isServerVerifiedNonTransfer(transaction: Transaction, existingTx?: Transaction, options?: ValidationOptions): boolean {
  if (options?.openingBalance === true) return true;
  if (options?.exactReversalOf && isExactReversalOf(transaction, options.exactReversalOf)) return true;
  if (existingTx && transaction.status === 'void') return true;
  return false;
}

/**
 * #1762 / OPEN-3573: refuse a new transfer that takes money out of one cash account and puts it into
 * another cash account in a different currency. One-sided entries, opening balances and reversals or
 * voids of saved entries are not new transfers, and neither is a change that leaves the money as saved.
 * Every write that can move an entry's lines between accounts asks this.
 */
export function crossCurrencyTransferRefusal(
  transaction: Transaction,
  accountsMap: Map<string, ValidationAccount | undefined>,
  homeCurrency: string | undefined,
  existingTx?: Transaction,
  options?: ValidationOptions,
): string | null {
  if (isServerVerifiedNonTransfer(transaction, existingTx, options)) return null;
  const books = String(homeCurrency || UNNAMED_BOOKS_CURRENCY).trim().toUpperCase() || UNNAMED_BOOKS_CURRENCY;
  const currencyOf = (account: ValidationAccount) => String(account.currency || books).trim().toUpperCase() || books;
  const moved = cashMovements(transaction, accountsMap, books);
  // `saved` is what the server holds (the stored entry, or the original of a correction), never the sender's words.
  const saved = options?.sameCashAs ?? existingTx;
  if (saved && isDeepStrictEqual(moved, cashMovements(saved, accountsMap, books))) return null;
  const out = [...moved].filter(([, m]) => (m.cents || m.books) < 0).map(([id]) => currencyOf(accountsMap.get(id)!));
  const into = [...moved].filter(([, m]) => (m.cents || m.books) > 0).map(([id]) => currencyOf(accountsMap.get(id)!));
  return out.some(from => into.some(to => from !== to)) ? TRANSFER_CURRENCY_REFUSAL : null;
}

/**
 * What an entry does to each cash account, net of its own lines, in the entry's currency and in the books'
 * (worked out from the rate, as saving does); an account that ends where it started is left out.
 */
function cashMovements(transaction: Transaction, accountsMap: Map<string, ValidationAccount | undefined>, books: string) {
  const settled = { ...transaction, lines: (transaction.lines || []).map(line => ({ ...line })) } as Transaction;
  settleHomeCurrency(settled, books);
  const currency = String(settled.currency || books).toUpperCase();
  const moved = new Map<string, { currency: string; cents: number; books: number }>();
  for (const line of settled.lines || []) {
    const account = accountsMap.get(line.accountId);
    // holdsMoney, not isCashAccount: a "Bank loan" liability must not count as a cash account.
    if (!account || !holdsMoney(account as ChartAccount)) continue;
    const at = moved.get(line.accountId) || { currency, cents: 0, books: 0 };
    moved.set(line.accountId, { currency, cents: at.cents + (Number(line.amountCents) || 0), books: at.books + lineAmount(line, settled, books) });
  }
  return new Map([...moved].filter(([, m]) => m.cents !== 0 || m.books !== 0));
}

export interface ValidationOptions {
  /** Server-verified original for journal.reverse; only an exact opposite line-for-line reversal may skip legacy strict labels or the transfer refusal. */
  exactReversalOf?: Transaction;
  /** Set only by server services that build opening-balance entries; never read from the entry's own metadata. */
  openingBalance?: boolean;
  /** Only the server-built, consolidation-only elimination command may set this. */
  consolidationElimination?: boolean;
  /** Server-loaded original of a correction: the replacement is allowed when its cash movements are exactly the original's, in both currencies. */
  sameCashAs?: Transaction;
}

/** Narrow check for a server-built exact reversal of a pre-strict original (same labels and opposite amounts). */
function isExactReversalOf(tx: Transaction, original: Transaction): boolean {
  if ((tx.type !== 'reversal' && tx.type !== 'actual') || tx.metadata?.isReversal !== true) return false;
  if (String(tx.metadata?.reversesTxId || '') !== String(original.id || '')) return false;
  if (tx.workspaceId !== original.workspaceId) return false;
  const lines = tx.lines || [];
  // a label on the original's heading is on the reversal's own line
  const originals = linesWithOwnLabels(entryWithLabelKeys(original));
  if (lines.length === 0 || lines.length !== originals.length) return false;
  return lines.every((line, index) => {
    const orig = originals[index];
    if (line.accountId !== orig.accountId || line.amountCents !== -orig.amountCents) return false;
    if (Number.isSafeInteger(orig.baseAmountCents)) {
      if (line.baseAmountCents !== -(orig.baseAmountCents as number)) return false;
    } else if (line.baseAmountCents !== orig.baseAmountCents) return false;
    // ARCH-2: a row saved with the older label fields and its reversal saved without them carry the same labels
    return isDeepStrictEqual(canonicalLineDimensions(line).dimensions ?? {}, canonicalLineDimensions(orig).dimensions ?? {})
      && isDeepStrictEqual(line.tags ?? [], orig.tags ?? [])
      && isDeepStrictEqual(line.splitAllocations ?? [], orig.splitAllocations ?? []);
  });
}

/** Refusal for a postable entry that breaks an opted-in strict label policy; null when it passes. */
export function strictPostingRefusal(transaction: Transaction, dimensions: DimensionDefinition[] | undefined): string | null {
  const enforced = enforcedDimensions(dimensions);
  if (!enforced.length) return null;
  const problems = labelRoleProblems(transaction, enforced, (transaction.lines || []).map(line => ({ id: line.accountId, name: line.accountName || line.accountId })));
  if (!problems.length) return null;
  const first = problems[0];
  return `Posting blocked by strict ${first.dimensionName} dimension policy (${first.kind}). Correct the dimension labels or turn off enforceOnPost for this axis.`;
}

export class TransactionValidator {
  
  static validateTransactionState(
    existingTx: Transaction, 
    context: ValidationContext, 
    options?: { isReversalUpdate?: boolean }
  ) {
    // 1. Period Lock (exempt if setting reversalEventId as part of a sanctioned reversal)
    const lock = !options?.isReversalUpdate && existingTx.date ? postingLock(existingTx.date, context.wsData, context.user.uid, worldValuesOfEntry(existingTx, context.wsData)) : null;
    if (lock) {
      throw new Error(`Period Locked: Cannot modify transaction on ${existingTx.date}: ${lockMessage(existingTx.date, lock).replace(/^Period Locked: /, '')}`);
    }

    // 2. Status Locks
    if ((existingTx.status === 'certified' || existingTx.status === 'void') && !hasPlatformAdminOverride(context.user)) {
      throw new Error(`Forbidden: Transaction ${existingTx.id} status is locked.`);
    }

    // 3. Ownership
    if (existingTx.workspaceId !== context.workspaceId) {
      throw new Error(`Forbidden: Transaction does not belong to authorized workspace.`);
    }
  }

  static async validateAndPrepare(
    transaction: Omit<Partial<Transaction>, 'type' | 'status' | 'lines'> & { type?: string; status?: string; lines?: Partial<Transaction['lines'][number]>[] },
    context: ValidationContext,
    existingTx?: Transaction,
    t?: Pick<import("../../server/db/pgFirestore").Transaction, 'getAll'> & { db?: Firestore },
    options?: ValidationOptions
  ): Promise<Transaction> {
    // The transaction's own database wins over a caller's `context.db`: a command step runs against the sandbox
    // handle, and a reference built from the live one would read live rows into the draft (or throw "a different
    // database scope"). Falls back to the caller's handle only for a plain mock transaction with no `db`.
    const db = t?.db ?? context.db ?? getDb();
    
    const homeCurrency = (context.wsData as { currency?: string } | undefined)?.currency;
    // Ensure ownership & workspace (N14: Unconditionally enforce ownership)
    transaction.workspaceId = context.workspaceId;
    transaction.uid = context.user.uid;

    // N9: Prevent ghost simulation IDs from persisting as regular ledger transactions
    if (transaction.id && typeof transaction.id === 'string' && transaction.id.startsWith('ghost-') && transaction.type !== 'forecast') {
      throw new PostingInputError("Invalid transaction ID: 'ghost-' prefix is reserved for ephemeral client simulations.");
    }

    // #88 & N15 - Semantic contract: totalAmountCents is ALWAYS absolute positive safe integer, using FX-aware line amounts
    if (Array.isArray(transaction.lines) && transaction.lines.length > 0) {
      const calculatedTotal = getAbsoluteTotal(transaction as Transaction, homeCurrency);
      if (!Number.isSafeInteger(calculatedTotal)) {
        throw new PostingInputError(`Validation Failed: totalAmountCents exceeds safe integer bounds.`);
      }
      transaction.totalAmountCents = calculatedTotal;
    } else if (transaction.totalAmountCents !== undefined && transaction.totalAmountCents !== null) {
      const absVal = Math.abs(Math.round(transaction.totalAmountCents));
      if (!Number.isSafeInteger(absVal)) {
        throw new PostingInputError(`Validation Failed: totalAmountCents exceeds safe integer bounds.`);
      }
      transaction.totalAmountCents = absVal;
    }

    // Full Schema Validation
    const parsed = TransactionSchema.safeParse(transaction);
    if (!parsed.success) {
      const errMsgs = parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join(', ');
      throw new PostingInputError(`Schema validation failed: ${errMsgs}`);
    }

    const validatedTx = {
      ...entryWithLabelKeys(parsed.data),
      // the entry being validated already has an id (an update keeps it); asking for a new doc id when it
      // does starts a write-side lookup for nothing, which a sandbox step refuses (FLO-15 reconciliation)
      id: parsed.data.id || transaction.id || db.collection("transactions").doc().id,
      totalAmountCents: transaction.totalAmountCents ?? 0
    } as Transaction;

    // 1. Period Lock
    const lock = validatedTx.date && postingLock(validatedTx.date, context.wsData, context.user.uid, worldValuesOfEntry(validatedTx, context.wsData));
    if (lock) throw new PostingInputError(lockMessage(validatedTx.date, lock), 'PERIOD_LOCKED');

    // 2. Status Locks
    if (existingTx && (existingTx.status === 'certified' || existingTx.status === 'void') && !hasPlatformAdminOverride(context.user)) {
      throw new PostingInputError(`Forbidden: Transaction ${existingTx.id} status is locked.`);
    }

    const certify = certifyRefusal(existingTx?.status, validatedTx.status, hasPlatformAdminOverride(context.user));
    if (certify) throw new PostingInputError(`Forbidden: ${certify}`);

    // 3. Ownership / Immutability
    if (existingTx && existingTx.workspaceId !== context.workspaceId) {
      throw new PostingInputError(`Forbidden: Transaction does not belong to authorized workspace.`);
    }

    // 4. Account Verification
    if (validatedTx.lines) {
      const accountIds = Array.from(new Set<string>(validatedTx.lines.map((l) => l.accountId).filter(Boolean)));
      if (accountIds.length > 0) {
        let accMap = context.accountsMap;
        if (!accMap) {
          const accRefs = accountIds.map(id => db.collection('chartAccounts').doc(id));
          const accSnaps = t ? await t.getAll(...accRefs) : await db.getAll(...accRefs);
          accMap = new Map<string, ValidationAccount | undefined>();
          for (const snap of accSnaps) {
            accMap.set(snap.id, snap.data() as ValidationAccount | undefined);
          }
        }
        for (const id of accountIds) {
          const accData = accMap.get(id);
          if (!accData || accData.workspaceId !== context.workspaceId) {
            throw new PostingInputError(`Account ${id} does not exist or does not belong to authorized workspace.`);
          }
        }
        for (const line of validatedTx.lines) {
          if (!line.accountName && accMap.has(line.accountId)) {
            line.accountName = accMap.get(line.accountId)?.name || 'Account';
          }
        }
        // F-7 (#2086): a supplier on a journal line exists in these books and sits on an expense line only.
        // The hand-entry doors answer the same rule in the same words before they reach here; this keeps
        // every other door (a reversal or a sandbox replay) honest too.
        const vendorIds = lineVendorIds(validatedTx.lines);
        if (vendorIds.length) {
          const placement = journalLineVendorPlacementProblem(validatedTx.lines, id => isExpenseAccount(accMap!.get(id) as ChartAccount | undefined));
          if (placement) throw new PostingInputError(placement);
          for (const vendorId of vendorIds) {
            const vendSnap = await db.collection('vendors').doc(vendorId).get();
            const vend = vendSnap.data() as { workspaceId?: unknown } | undefined;
            const missing = missingPartyProblem('supplier', vendorId, !!vend && vend.workspaceId === context.workspaceId);
            if (missing) throw new PostingInputError(missing);
          }
        }
        // #1762 / OPEN-3573: never move money between two cash accounts in different currencies without an owner rule.
        const currencyRefusal = crossCurrencyTransferRefusal(validatedTx, accMap, homeCurrency, existingTx, options);
        if (currencyRefusal) throw new PostingInputError(currencyRefusal);
      }
    }

    // 5. Double Entry (in the entry's currency, then in the home currency — BUG-07)
    DoubleEntryValidator.validateJournalEntry(validatedTx);
    settleHomeCurrency(validatedTx, homeCurrency);
    // Strict axis gates are opt-in. Advisory findings remain the default; an opted-in axis refuses
    // a post when any line lacks its value or a self-balancing value does not net to zero.
    const dimensions = (context.wsData as { dimensions?: DimensionDefinition[] } | undefined)?.dimensions || [];
    const legacyExactReversal = options?.exactReversalOf ? isExactReversalOf(validatedTx, options.exactReversalOf) : false;
    if (!legacyExactReversal) {
      const strictRefusal = strictPostingRefusal(validatedTx, dimensions);
      if (strictRefusal) throw new PostingInputError(strictRefusal);
      // TB-7: books per Company must balance per Company; overall balance is not enough.
      // Consolidation-only eliminations deliberately offset different companies in the group view.
      // Never trust metadata supplied by a journal caller to grant this exception.
      const elimination = options?.consolidationElimination === true
        && validatedTx.metadata?.consolidationOnly === true && validatedTx.metadata?.isPathBElimination === true;
      if (!elimination) {
        settleCompanyRounding(validatedTx, dimensions, undefined, homeCurrency);
        let companyNodes: import('../../types').DimensionNode[] | undefined;
        let gaps = companyBalanceGaps(validatedTx, dimensions, companyNodes, homeCurrency);
        if (gaps.length) {
          const axis = companyAxisId(dimensions);
          companyNodes = axis ? (await db.collection('dimensionNodes').where('workspaceId', '==', context.workspaceId)
            .where('dimensionId', '==', axis).get()).docs.map(doc => doc.data() as unknown as import('../../types').DimensionNode) : [];
          settleCompanyRounding(validatedTx, dimensions, companyNodes, homeCurrency);
          gaps = companyBalanceGaps(validatedTx, dimensions, companyNodes, homeCurrency);
        }
        if (gaps.length) {
          const companyRefusal = companyBalanceRefusal(validatedTx, dimensions, companyNodes, homeCurrency);
          if (companyRefusal) throw new PostingInputError(companyRefusal);
        }
      }
    }
    // #654: settling can move a rounding cent onto a line; the total follows the settled home amounts
    if (Array.isArray(validatedTx.lines) && validatedTx.lines.length > 0) validatedTx.totalAmountCents = getAbsoluteTotal(validatedTx, homeCurrency);
    
    // 6. Server-Authoritative Forensic Hash Stamping
    if (!process.env.SYSTEM_SALT && process.env.NODE_ENV !== 'test') {
      throw new Error("SYSTEM_SALT environment variable is required for forensic stamping.");
    }
    const forensicHash = SecurityService.generateForensicHash(validatedTx);
    validatedTx.verification = {
      ...validatedTx.verification,
      status: 'verified',
      verifiedAt: new Date().toISOString(),
      verifiedBy: 'server-vault',
      timestamp: new Date().toISOString(),
      hash: forensicHash
    };

    return validatedTx;
  }
}

