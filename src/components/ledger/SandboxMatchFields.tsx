import React, { useMemo } from 'react';
import { MoneyInput } from '../ui/MoneyInput';
import { useAssistantText } from '../intelligence/assistantText';
import { useReportDates } from '../reporting/useReportDates';
import { resolveAccountRole } from '../../lib/accountUtils';
import { formatCurrency } from '../../lib/moneyFormat';
import { cashLegForBankLine } from '../../lib/reconciliationSuggestions';
import { billFieldsOf, invoiceFieldsOf, type MatchProposalFields, type PaymentProposalFields, type ReviewStep } from '../../lib/sandboxReviewContract';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useLedgerStore } from '../../stores/useLedgerStore';
import type { BankStatementLine, ChartAccount, Transaction } from '../../types';

const labelClass = 'block text-xs font-medium text-[var(--muted)] mb-1';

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
  const { loading } = useLedgerCollections('bankLines');
  const transactions = useLedgerStore(s => s.transactions) as Transaction[];
  const line = useLedgerStore(s => (s.bankLines as BankStatementLine[]).find(row => row.id === value.bankLineId));
  const choices = useMatchChoices(line, currency);
  const chosen = transactions.find(entry => entry.id === value.transactionId);
  const text = (entry: Transaction) => `${dates.dateText(entry.date)} · ${entry.description || entry.id}`;
  return (
    <div className="space-y-3">
      <div>
        <p className={labelClass}>{t('Bank line')}</p>
        <p className="text-sm text-[var(--text)]">
          {line ? <><bdi>{dates.dateText(line.date)} · {line.description}</bdi> · <bdi className="tabular-nums">{formatCurrency(line.amountCents, line.currency || currency)}</bdi></>
            : loading ? t('Loading…') : <><bdi>{value.bankLineId}</bdi> · {t('This bank line is not loaded here, so other entries cannot be offered.')}</>}
        </p>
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

/** The documents a payment settles, from the books or from an earlier step of the same draft. */
function usePaidDocuments(steps: ReviewStep[], home: string): Map<string, PaidDocument> {
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  return useMemo(() => {
    const found = new Map<string, PaidDocument>();
    const add = (id: string | null | undefined, row: { number?: string; currency?: string } | null, party?: string) => {
      if (id && row) found.set(id, { name: [row.number, party].filter(Boolean).join(' · ') || id, currency: row.currency || home });
    };
    for (const step of steps) {
      const invoice = step.command === 'invoice.create' ? invoiceFieldsOf(step.input) : null;
      const bill = step.command === 'bill.create' ? billFieldsOf(step.input) : null;
      add(step.preview.entityId, invoice ?? bill, invoice?.customerName ?? bill?.vendorName);
    }
    for (const row of invoices) add(row.id, row, row.customerName);
    for (const row of bills) add(row.id, row, row.vendorName);
    return found;
  }, [steps, invoices, bills, home]);
}

/** How much of a payment goes to each document. Its amounts are in the documents' own currency, so none is shown without it. */
export function PaymentFields({ id, value, steps, currency, disabled, onChange }: {
  id: string; value: PaymentProposalFields; steps: ReviewStep[]; currency: string; disabled: boolean; onChange: (next: PaymentProposalFields) => void;
}) {
  const t = useAssistantText();
  const { loading } = useLedgerCollections('invoices', 'bills');
  const documents = usePaidDocuments(steps, currency);
  const known = value.allocations.map(row => documents.get(row.documentId)?.currency).find(code => code !== undefined);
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
          <label htmlFor={`${id}-document-${position}`} className={labelClass}>{t('Amount for {document}', { document: documents.get(row.documentId)?.name ?? row.documentId })}</label>
          <MoneyInput id={`${id}-document-${position}`} value={row.amountCents} currency={paidIn} min={0} disabled={disabled}
            onChange={amountCents => onChange({ ...value, allocations: value.allocations.map((other, index) => index === position ? { ...other, amountCents } : other) })} />
        </div>
      ))}
      {!paidIn && <p className="text-sm text-[var(--muted)]">{loading ? t('Loading…') : t('The documents this payment settles are not loaded here, so their currency is not known and the amounts cannot be changed.')}</p>}
    </div>
  );
}
