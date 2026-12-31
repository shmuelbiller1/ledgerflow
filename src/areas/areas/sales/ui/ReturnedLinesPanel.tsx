import { useMemo, useState } from 'react';
import { hasRoleAtLeast, useCurrentRole } from '../../../hooks/useCurrentRole';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { formatCurrency, formatDate } from '../../../lib/utils';
import { financeWords } from '../../../locales/areas/finance';
import { useArea } from '../../../locales/useArea';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import type { BankStatementLine, Payment } from '../../../types';
import { returnedLines } from '../domain/returnedLines';
import ReturnedPaymentDialog from './ReturnedPaymentDialog';

/** Bank page: lines that look like a payment the bank took back. It only asks; recording is a press in the window it opens. */
export default function ReturnedLinesPanel() {
  const t = useArea(financeWords);
  const home = useBookCurrency();
  const canRecord = hasRoleAtLeast(useCurrentRole(), 'bookkeeper');
  const bankLines = useLedgerStore(s => s.bankLines);
  const payments = useLedgerStore(s => s.payments);
  useLedgerCollections('bankLines', 'payments');
  const [chosen, setChosen] = useState<{ payment: Payment; line: BankStatementLine } | null>(null);
  const found = useMemo(() => returnedLines(bankLines || [], payments || [], home), [bankLines, payments, home]);
  if (!canRecord || (!found.length && !chosen)) return null;
  return (
    <section aria-label={t('returnedLinesPanel.title')} className="mb-4 shrink-0 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
      <h2 className="text-base font-bold text-[var(--text)]">{t('returnedLinesPanel.title')}</h2>
      <p className="text-sm text-[var(--muted)]">{t('returnedLinesPanel.explain')}</p>
      <ul className="mt-2">
        {found.flatMap(({ line, payments: could }) => could.map(payment => {
          const name = payment.contactName || payment.contactId;
          return (
            <li key={`${line.id} ${payment.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[var(--line)] py-2 text-sm">
              <span className="min-w-0 flex-1 basis-64">
                <span className="block break-words font-semibold text-[var(--text)]"><bdi>{line.description}</bdi></span>
                <span className="block text-xs text-[var(--muted)]">{formatDate(line.date)} · {t('returnedLinesPanel.could', { name, date: formatDate(payment.date) })}</span>
              </span>
              <span dir="ltr" className="font-mono tabular-nums text-[var(--text)]">{formatCurrency(line.amountCents, line.currency || home)}</span>
              <button type="button" className="btn-tonal" aria-label={t('returnedLinesPanel.recordFor', { name, line: line.description })} onClick={() => setChosen({ payment, line })}>{t('returnedLinesPanel.record')}</button>
            </li>
          );
        }))}
      </ul>
      {chosen && <ReturnedPaymentDialog payment={chosen.payment} line={chosen.line} onClose={() => setChosen(null)} />}
    </section>
  );
}
