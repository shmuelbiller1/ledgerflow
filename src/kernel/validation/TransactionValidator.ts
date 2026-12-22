import { isDeepStrictEqual } from 'node:util';
import { Transaction, type DimensionDefinition } from '../../types';
import { DoubleEntryValidator, PostingInputError } from './DoubleEntryValidator';
import { getDb, type Firestore } from '../../server/db/firestore';
import { TransactionSchema } from '../../schemas';
import { getAbsoluteTotal } from '../../lib/txFilters';
import { SecurityService } from '../../services/securityService';
import { lockMessage, postingLock, worldValuesOfEntry } from '../../lib/periodLock';
import { settleHomeCurrency } from '../../lib/txFilters';
import { certifyRefusal } from '../../server/services/ledgerEditGuards';
import { enforcedDimensions, labelRoleProblems } from '../../lib/labelRoles';

export interface ValidationContext {
  workspaceId: string;
  user: { uid: string; admin?: boolean };
  wsData: import("../../lib/periodLock").PeriodLockSettings | undefined;
  db?: Firestore;
  accountsMap?: Map<string, { workspaceId?: string; name?: string } | undefined>;
}

export interface ValidationOptions {
  exactReversalOf?: Transaction;
}

function isExactReversalOf(tx: Transaction, original: Transaction): boolean {
  if (tx.type !== 'reversal' || tx.metadata?.isReversal !== true) return false;
  if (String(tx.metadata?.reversesTxId || '') !== String(original.id || '')) return false;
  if (tx.workspaceId !== original.workspaceId) return false;
  const lines = tx.lines || [];
  const originals = original.lines || [];
  if (lines.length === 0 || lines.length !== originals.length) return false;
  return lines.every((line, index) => {
    const orig = originals[index];
    if (line.accountId !== orig.accountId || line.amountCents !== -orig.amountCents) return false;
    if (Number.isSafeInteger(orig.baseAmountCents)) {
      if (line.baseAmountCents !== -(orig.baseAmountCents as number)) return false;
    } else if (line.baseAmountCents !== orig.baseAmountCents) return false;
    return isDeepStrictEqual(line.dimensions ?? {}, orig.dimensions ?? {})
      && isDeepStrictEqual(line.tags ?? [], orig.tags ?? [])
      && isDeepStrictEqual(line.splitAllocations ?? [], orig.splitAllocations ?? [])
      && (line.project ?? undefined) === (orig.project ?? undefined)
      && (line.department ?? undefined) === (orig.department ?? undefined)
      && (line.location ?? undefined) === (orig.location ?? undefined)
      && (line.class ?? undefined) === (orig.class ?? undefined);
  });
}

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
    const lock = !options?.isReversalUpdate && existingTx.date ? postingLock(existingTx.date, context.wsData, context.user.uid, worldValuesOfEntry(existingTx, context.wsData)) : null;
    if (lock) {
      throw new Error(`Period Locked: Cannot modify transaction on ${existingTx.date}: ${lockMessage(existingTx.date, lock).replace(/^Period Locked: /, '')}`);
    }

    if ((existingTx.status === 'certified' || existingTx.status === 'void') && !context.user.admin) {
      throw new Error(`Forbidden: Transaction ${existingTx.id} status is locked.`);
    }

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
    const db = t?.db ?? context.db ?? getDb();
    
    transaction.workspaceId = context.workspaceId;
    transaction.uid = context.user.uid;

    if (transaction.id && typeof transaction.id === 'string' && transaction.id.startsWith('ghost-') && transaction.type !== 'forecast') {
      throw new PostingInputError("Invalid transaction ID: 'ghost-' prefix is reserved for ephemeral client simulations.");
    }

    if (Array.isArray(transaction.lines) && transaction.lines.length > 0) {
      const calculatedTotal = getAbsoluteTotal(transaction as Transaction);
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

    const parsed = TransactionSchema.safeParse(transaction);
    if (!parsed.success) {
      const errMsgs = parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join(', ');
      throw new PostingInputError(`Schema validation failed: ${errMsgs}`);
    }

    const validatedTx = {
      ...parsed.data,
      id: parsed.data.id || transaction.id || db.collection("transactions").doc().id,
      totalAmountCents: transaction.totalAmountCents ?? 0
    } as Transaction;

    const lock = validatedTx.date && postingLock(validatedTx.date, context.wsData, context.user.uid, worldValuesOfEntry(validatedTx, context.wsData));
    if (lock) throw new PostingInputError(lockMessage(validatedTx.date, lock), 'PERIOD_LOCKED');

    if (existingTx && (existingTx.status === 'certified' || existingTx.status === 'void') && !context.user.admin) {
      throw new PostingInputError(`Forbidden: Transaction ${existingTx.id} status is locked.`);
    }

    const certify = certifyRefusal(existingTx?.status, validatedTx.status, Boolean(context.user.admin));
    if (certify) throw new PostingInputError(`Forbidden: ${certify}`);

    if (existingTx && existingTx.workspaceId !== context.workspaceId) {
      throw new PostingInputError(`Forbidden: Transaction does not belong to authorized workspace.`);
    }

    if (validatedTx.lines) {
      const accountIds = Array.from(new Set<string>(validatedTx.lines.map((l) => l.accountId).filter(Boolean)));
      if (accountIds.length > 0) {
        let accMap = context.accountsMap;
        if (!accMap) {
          const accRefs = accountIds.map(id => db.collection('chartAccounts').doc(id));
          const accSnaps = t ? await t.getAll(...accRefs) : await db.getAll(...accRefs);
          accMap = new Map<string, { workspaceId?: string; name?: string } | undefined>();
          for (const snap of accSnaps) {
            accMap.set(snap.id, snap.data() as { workspaceId?: string; name?: string } | undefined);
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
      }
    }

    DoubleEntryValidator.validateJournalEntry(validatedTx);
    settleHomeCurrency(validatedTx, (context.wsData as { currency?: string } | undefined)?.currency);
    const dimensions = (context.wsData as { dimensions?: DimensionDefinition[] } | undefined)?.dimensions || [];
    const legacyExactReversal = options?.exactReversalOf ? isExactReversalOf(validatedTx, options.exactReversalOf) : false;
    if (!legacyExactReversal) {
      const strictRefusal = strictPostingRefusal(validatedTx, dimensions);
      if (strictRefusal) throw new PostingInputError(strictRefusal);
    }
    if (Array.isArray(validatedTx.lines) && validatedTx.lines.length > 0) validatedTx.totalAmountCents = getAbsoluteTotal(validatedTx);
    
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

