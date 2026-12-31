import type { DocumentData, Firestore, Transaction as DbTransaction } from '../db/firestore';
import { FieldValue } from '../db/firestore';
import type { Transaction } from '../../types';
import { TransactionTemplates } from '../../kernel/templates/TransactionTemplates';
import { TransactionValidator } from '../../kernel/validation/TransactionValidator';
import { linesWithOwnLabels } from '../../lib/dimensionUtils';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { freeBankLinesOf } from '../../areas/banking/server/freedBankLines';
import { ledgerCreate, ledgerMark } from './ledgerDoor';

/** The kinds of entry taken back here; the opposite entry is of the same kind, so the cash flow puts both in one section. */
const KINDS = { payRun: 'pay-run', disposal: 'asset-disposal', partialDisposal: 'asset-partial-disposal' } as const;

type Entry = Transaction & { isReconciled?: boolean; reconciled?: boolean };

/**
 * Takes back the entry of something undone here (a pay run, the sale of an asset). It is voided, and the bank lines
 * matched to it wait again. An entry agreed in a finished bank reconciliation stays, or that statement would no longer
 * add up: an opposite entry of the same day is posted, as for a payment. Whether the day is open the caller has checked.
 * Reads now; the returned function writes and says whether the entry is void.
 */
export async function takeBackEntry(db: Firestore, t: DbTransaction, input: { workspaceId: string; uid: string; workspace: DocumentData; kind: keyof typeof KINDS; reason: string }, entry: Entry): Promise<() => { voided: boolean }> {
  const { workspaceId, uid, workspace, kind, reason } = input;
  const ref = db.collection('transactions').doc(entry.id), now = new Date().toISOString();
  if (entry.status === 'void' || entry.reversalEventId) return () => ({ voided: entry.status === 'void' });
  if (entry.isReconciled !== true && entry.reconciled !== true) {
    const free = await freeBankLinesOf(db, t, workspaceId, [entry], { workspace, uid });
    return () => {
      free();
      ledgerMark(t, ref, { status: 'void', voidedReason: reason, voidedAt: now, updatedAt: now });
      return { voided: true };
    };
  }
  const opposite = await TransactionValidator.validateAndPrepare({
    id: db.collection('transactions').doc().id, workspaceId, uid, date: entry.date, description: `${reason}: ${entry.description}`,
    totalAmountCents: entry.totalAmountCents, currency: entry.currency || bookCurrencyFrom(workspace), exchangeRate: entry.exchangeRate || 1,
    status: 'completed', type: 'reversal', parentEventId: entry.id,
    lines: TransactionTemplates.buildReversalLines(linesWithOwnLabels(entry as never) as never, entry.description),
    metadata: { type: KINDS[kind], isReversal: true, reversesTxId: entry.id, reversalReason: reason },
  }, { workspaceId, user: { uid }, wsData: workspace }, undefined, t, { exactReversalOf: entry });
  return () => {
    ledgerCreate(t, db.collection('transactions').doc(opposite.id), { ...opposite, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    ledgerMark(t, ref, { reversalEventId: opposite.id, updatedAt: now });
    return { voided: false };
  };
}
