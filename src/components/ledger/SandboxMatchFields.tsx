import React, { useEffect, useMemo, useState } from 'react';
import { MoneyInput } from '../ui/MoneyInput';
import { LoadingState } from '../ui/LoadingState';
import { useAssistantText } from '../intelligence/assistantText';
import { useReportDates } from '../reporting/useReportDates';
import { resolveAccountRole } from '../../lib/accountUtils';
import { formatCurrency } from '../../lib/moneyFormat';
import { doc, getDoc } from '../../lib/db/firestore';
import { cashLegForBankLine } from '../../areas/banking/domain/reconciliationSuggestions';
import { billFieldsOf, invoiceFieldsOf, type MatchProposalFields, type PaymentProposalFields, type ReviewStep } from '../../lib/sandboxReviewContract';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { db } from '../../firebase';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import type { BankStatementLine, ChartAccount, Transaction } from '../../types';

const labelClass = 'block text-xs font-medium text-[var(--muted)] mb-1';

type SavedRecord = Record<string, unknown> & { id: string };

/**
 * Records the loaded lists do not hold: those lists are capped, so an old one is read by its id. `wanted` names them as
 * `collection/id`; a record that is gone, unreadable or of other books is left out.
 */
function useSavedRecords(wanted: string[]): { records: Map<string, SavedRecord>; loading: boolean } {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const [found, setFound] = useState<{ key: string; records: Map<string, SavedRecord> }>({ key: '', records: new Map() });
  const names = wanted.join('\n');
  const key = names && `${workspaceId}\n${names}`;
  useEffect(() => {
    if (!key) return;
    let current = true;
    const read = async (name: string) => {
      const at = name.indexOf('/');
      const snapshot = await getDoc(doc(db, name.slice(0, at), name.slice(at + 1)));
      const data = snapshot.exists() ? snapshot.data() as Record<string, unknown> : undefined;
      return data?.workspaceId === workspaceId ? [name, { ...data, id: snapshot.id }] as const : undefined;
    };
    void Promise.allSettled(names.split('\n').map(read)).then(results => {
      if (current) setFound({ key, records: new Map(results.flatMap(result => (result.status === 'fulfilled' && result.value ? [result.value] : []))) });
    });
    return () => { current = false; };
  }, [key, names, workspaceId]);
  return found.key === key ? { records: found.records, loading: false } : { records: new Map(), loading: true };
}

/** The posted entries that moved exactly this line's amount in its account and clear no other line: what the server accepts. */
function useMatchChoices(line: BankStatementLine | undefined, home: string): Transaction[] {
  const transactions = useLedgerStore(s => s.transactions) as Transaction[];
  const bankLines = useLedgerStore(s => s.bankLines) as BankStatementLine[];
  const accounts = useLedgerStore(s => s.accounts) as ChartAccount[];
  return useMemo(() => {
    if (!line) return [];
    const cash = new Set(accounts.filter(account => resolveAccountRole(account) === 'cash').map(account => account.id));
    if (line.accountId) cash.add(line.accountId);
    const taken = new Set(bankLines.filter(row => row.id !== line.id && row.status === 'matched' && row.accountId === line.accountId).map(row => row.matchedTransactionId));
    return transactions
      .filter(entry => isPostable(entry) && !taken.has(entry.id)
        && cashLegForBankLine(entry, cash, line, row => lineAmount(row as Parameters<typeof lineAmount>[0], entry, home)) === line.amountCents)
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [line, transactions, bankLines, accounts, home]);
}

/** One bank line and the entry it clears against. The bank line itself is evidence and stays as it is. */
export function MatchFields({ id, value, currency, disabled, onChange }: {
  id: string; value: MatchProposalFields; currency: string; disabled: boolean; onChange: (next: MatchProposalFields) => void;
}) {
  const t = useAssistantText();
  const dates = useReportDates();
  const lists = useLedgerCollections('bankLines');
  const transactions = useLedgerStore(s => s.transactions) as Transaction[];
  const listed = useLedgerStore(s => (s.bankLines as BankStatementLine[]).find(row => row.id === value.bankLineId));
  const saved = useSavedRecords(!listed && !lists.loading ? [`bankLines/${value.bankLineId}`] : []);
  const loading = lists.loading || saved.loading;
  const line = listed ?? saved.records.get(`bankLines/${value.bankLineId}`) as BankStatementLine | undefined;
  const choices = useMatchChoices(line, currency);
  const chosen = transactions.find(entry => entry.id === value.transactionId);
  const text = (entry: Transaction) => `${dates.dateText(entry.date)} · ${entry.description || entry.id}`;
  return (
    <div className="space-y-3">
      <div>
        <p className={labelClass}>{t('Bank line')}</p>
        {line ? <p className="text-sm text-[var(--text)]"><bdi>{dates.dateText(line.date)} · {line.description}</bdi> · <bdi className="tabular-nums">{formatCurrency(line.amountCents, line.currency || currency)}</bdi></p>
          : loading ? <LoadingState label={t('Loading…')} rows={1} />
          : <p className="text-sm text-[var(--text)]"><bdi>{value.bankLineId}</bdi> · {t('This bank line is not loaded here, so other entries cannot be offered.')}</p>}
      </div>
      <div>
        <label htmlFor={`${id}-entry`} className={labelClass}>{t('Matched entry')}</label>
        <select id={`${id}-entry`} className="input-field w-full" disabled={disabled} value={value.transactionId} onChange={e => onChange({ ...value, transactionId: e.target.value })}>
          {!choices.some(entry => entry.id === value.transactionId) && <option value={value.transactionId}>{chosen ? text(chosen) : value.transactionId}</option>}
          {choices.map(entry => <option key={entry.id} value={entry.id}>{text(entry)}</option>)}
        </select>
        {line && <p className="mt-1 text-xs text-[var(--muted)]">{t('Only posted entries that moved the same amount in this account are listed.')}</p>}
      </div>
    </div>
  );
}

interface PaidDocument { name: string; currency: string }

/** An invoice and a bill may have the same id, so a document is known by its type and id: `collection/id`. */
const paidKey = (row: PaymentProposalFields['allocations'][number]) => `${row.documentType === 'bill' ? 'bills' : 'invoices'}/${row.documentId}`;

/** The documents a payment settles, from the books or from an earlier step of the same draft. */
function usePaidDocuments(value: PaymentProposalFields, steps: ReviewStep[], home: string): { documents: Map<string, PaidDocument>; loading: boolean } {
  const lists = useLedgerCollections('invoices', 'bills');
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const documents = useMemo(() => {
    const found = new Map<string, PaidDocument>();
    const add = (collection: 'invoices' | 'bills', id: string | null | undefined, row: { number?: string; currency?: string } | null, party?: string) => {
      if (id && row) found.set(`${collection}/${id}`, { name: [row.number, party].filter(Boolean).join(' · ') || id, currency: row.currency || home });
    };
    for (const step of steps) {
      const invoice = step.command === 'invoice.create' ? invoiceFieldsOf(step.input) : null;
      const bill = step.command === 'bill.create' ? billFieldsOf(step.input) : null;
      add('invoices', step.preview.entityId, invoice, invoice?.customerName);
      add('bills', step.preview.entityId, bill, bill?.vendorName);
    }
    for (const row of invoices) add('invoices', row.id, row, row.customerName);
    for (const row of bills) add('bills', row.id, row, row.vendorName);
    return found;
  }, [steps, invoices, bills, home]);
  const missing = value.allocations.filter(row => row.documentId).map(paidKey).filter(key => !documents.has(key));
  const saved = useSavedRecords(lists.loading ? [] : missing);
  if (saved.records.size === 0) return { documents, loading: lists.loading || saved.loading };
  const all = new Map(documents);
  for (const [key, row] of saved.records) {
    const { number, currency, customerName, vendorName } = row as { number?: string; currency?: string; customerName?: string; vendorName?: string };
    all.set(key, { name: [number, customerName ?? vendorName].filter(Boolean).join(' · ') || row.id, currency: currency || home });
  }
  return { documents: all, loading: false };
}

/** How much of a payment goes to each document. Its amounts are in the documents' own currency, so none is shown without it. */
export function PaymentFields({ id, value, steps, currency, disabled, onChange }: {
  id: string; value: PaymentProposalFields; steps: ReviewStep[]; currency: string; disabled: boolean; onChange: (next: PaymentProposalFields) => void;
}) {
  const t = useAssistantText();
  const { documents, loading } = usePaidDocuments(value, steps, currency);
  const known = value.allocations.map(row => documents.get(paidKey(row))?.currency).find(code => code !== undefined);
  const paidIn = value.allocations.length === 0 ? currency : known;
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      {value.date !== null && (
        <div>
          <label htmlFor={`${id}-date`} className={labelClass}>{t('Payment date')}</label>
          <input id={`${id}-date`} type="date" className="input-field w-full" readOnly={disabled} value={value.date.slice(0, 10)} onChange={e => onChange({ ...value, date: e.target.value })} />
        </div>
      )}
      {paidIn && value.amountCents !== null && (
        <div>
          <label htmlFor={`${id}-amount`} className={labelClass}>{t('Amount')}</label>
          <MoneyInput id={`${id}-amount`} value={value.amountCents} currency={paidIn} min={1} disabled={disabled} onChange={amountCents => onChange({ ...value, amountCents })} />
        </div>
      )}
      {paidIn && value.allocations.map((row, position) => (
        <div key={`${row.documentType}:${row.documentId}`}>
          <label htmlFor={`${id}-document-${position}`} className={labelClass}>{t('Amount for {document}', { document: documents.get(paidKey(row))?.name ?? row.documentId })}</label>
          <MoneyInput id={`${id}-document-${position}`} value={row.amountCents} currency={paidIn} min={0} disabled={disabled}
            onChange={amountCents => onChange({ ...value, allocations: value.allocations.map((other, index) => index === position ? { ...other, amountCents } : other) })} />
        </div>
      ))}
      {!paidIn && (loading ? <LoadingState label={t('Loading…')} rows={1} /> : <p className="text-sm text-[var(--muted)]">{t('The documents this payment settles are not loaded here, so their currency is not known and the amounts cannot be changed.')}</p>)}
    </div>
  );
}
