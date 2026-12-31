import { runCommand } from '../../../lib/runCommand';
import { useUIStore } from '../../../stores/useUIStore';
import { translateScreenString } from '../../../lib/i18n/screenTranslations';
import React, { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useAuthStore } from '../../../stores/useAuthStore';
import { getIdToken } from '../../../firebase';
import { isUndepositedFundsAccount, resolveAccountRole } from '../../../lib/accountUtils';
import { formatDate, formatCurrency, getLocalDateISO } from '../../../lib/utils';
import AsyncButton from '../../../components/ui/AsyncButton';
import { openBooksCurrency } from '../../../lib/currencyMinorUnits';
import { usePaymentsWaiting } from '../../../hooks/usePaymentsWaiting';
import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import { bankingWords } from '../../../locales/areas/banking';
import { useArea } from '../../../locales/useArea';

/** Take payments waiting in Undeposited Funds to the bank as one deposit (matches the bank's single line). */
export default function MakeDepositDialog({ onClose }: { onClose: () => void }) {
  const t = useArea(bankingWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const accounts = useLedgerStore(s => s.accounts);
  const bookCurrency = useLedgerStore(s => s.baseCurrency) || openBooksCurrency();
  const [initialDate] = useState(getLocalDateISO);
  const [bankAccountId, setBankAccountId] = useState('');
  const [date, setDate] = useState(initialDate);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const isDirty = chosen.size > 0 || bankAccountId !== '' || date !== initialDate;
  const requestClose = useGuardedClose(isDirty, t('makeDepositDialog.deposit'), onClose);
  const { dialogProps, titleId } = useDialog(requestClose);
  const language = useUIStore(st => st.language);
  const bankText = (key: string, fallback: string) => translateScreenString('banking', key, language, fallback);

  const bankAccounts = useMemo(() => (accounts || []).filter(a => resolveAccountRole(a) === 'cash'), [accounts]);
  const hasHolding = (accounts || []).some(isUndepositedFundsAccount);
  const waiting = usePaymentsWaiting(bookCurrency);
  const total = waiting.filter(p => chosen.has(p.id)).reduce((sum, p) => sum + p.inBooks, 0);

  const toggle = (id: string) => setChosen(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bankAccountId) return toast.error(t('makeDepositDialog.chooseBankAccount'));
    if (chosen.size === 0) return toast.error(t('makeDepositDialog.choosePaymentsYouTookBank'));
    setBusy(true);
    try {
      const token = await getIdToken().catch(() => null);
      const answer = await runCommand<{ data?: { totalCents?: number } } | null>({
        path: '/api/v1/payments/deposits',
        method: 'POST',
        token,
        body: { workspaceId, bankAccountId, date, paymentIds: [...chosen] },
      });
      // the server's figure: it moves exactly what each payment put into the holding account
      toast.success(t('makeDepositDialog.depositRecorded', { amount: formatCurrency(answer?.data?.totalCents ?? total, bookCurrency) }));
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <form onSubmit={submit} className="max-h-[90vh] w-full max-w-lg rounded-xl border border-[var(--line)] bg-[var(--panel)] text-[var(--text)] flex flex-col overflow-hidden">
        <div role="region" aria-labelledby={titleId} tabIndex={0} className="min-h-0 flex-1 overflow-y-auto p-6 space-y-4">{/* NOSONAR: S6845 — focusable scrollable dialog body */}
        <div>
          <h2 id={titleId} className="text-lg font-bold">{bankText('deposit.title', 'Make deposit')}</h2>
          <p className="text-xs text-[var(--muted)]">{bankText('deposit.intro', 'Payments received into Undeposited Funds, taken to the bank together.')}</p>
        </div>
        {!hasHolding ? (
          <p className="text-sm text-[var(--muted)]">{bankText('deposit.noHolding', 'Add an asset account named “Undeposited Funds” in the Chart of Accounts, then receive payments into it.')}</p>
        ) : (
          <>
            <fieldset className="space-y-2">
              <legend className="text-xs font-bold">{bankText('deposit.waiting', 'Waiting to be deposited')}</legend>
              {waiting.length === 0 && <p className="text-xs text-[var(--muted)]">{bankText('deposit.nothing', 'Nothing is waiting.')}</p>}
              {waiting.map(p => (
                <div key={p.id} className="flex min-h-11 items-center gap-2 text-sm">
                  <input id={`dep-${p.id}`} type="checkbox" checked={chosen.has(p.id)} onChange={() => toggle(p.id)} />
                  <label htmlFor={`dep-${p.id}`} className="flex min-h-11 flex-1 items-center truncate">{formatDate(p.date)} · {p.contactName || p.number || p.id}</label>
                  <span className="font-mono">{formatCurrency(p.amountCents, p.currency)}</span>
                </div>
              ))}
            </fieldset>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="deposit-bank" className="text-xs font-bold">{bankText('deposit.bank', 'Bank account')}</label>
                <select id="deposit-bank" value={bankAccountId} onChange={e => setBankAccountId(e.target.value)} className="input-field w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm">
                  <option value="">{bankText('deposit.choose', 'Choose…')}</option>
                  {bankAccounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="deposit-date" className="text-xs font-bold">{bankText('deposit.date', 'Date')}</label>
                <input id="deposit-date" type="date" value={date} onChange={e => setDate(e.target.value)} className="input-field w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm" />
              </div>
            </div>
            <p className="text-sm font-bold">{bankText('deposit.total', 'Deposit total:')} <span className="font-mono">{formatCurrency(total, bookCurrency)}</span></p>
          </>
        )}
        </div>
        <div className="flex justify-end gap-2 p-6 pt-4 border-t border-[var(--line)]">
          <button type="button" onClick={requestClose} className="btn-tonal">{bankText('action.cancel', 'Cancel')}</button>
          <AsyncButton type="submit" variant="primary" loading={busy} loadingText={bankText('deposit.saving', 'Saving…')} disabled={!hasHolding}>{bankText('deposit.record', 'Record deposit')}</AsyncButton>
        </div>
      </form>
    </div>
  );
}
