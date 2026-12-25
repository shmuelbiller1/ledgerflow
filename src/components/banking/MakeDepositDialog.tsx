import { runCommand } from '../../lib/runCommand';
import { useUIStore } from '../../stores/useUIStore';
import { translateScreenString } from '../../lib/i18n/screenTranslations';
import React, { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { getIdToken } from '../../firebase';
import { isUndepositedFundsAccount, resolveAccountRole } from '../../lib/accountUtils';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import { convertMinorUnits, openBooksCurrency } from '../../lib/currencyMinorUnits';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { bankingWords } from '../../locales/areas/banking';
import { useArea } from '../../locales/useArea';

type WaitingPayment = { id: string; number?: string; contactName?: string; date?: string; amountCents: number; currency: string; inBooks: number; holdingId: string };

/** Take payments waiting in Undeposited Funds to the bank as one deposit (matches the bank's single line). */
export default function MakeDepositDialog({ onClose }: { onClose: () => void }) {
  const t = useArea(bankingWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const payments = useLedgerStore(s => s.payments);
  const accounts = useLedgerStore(s => s.accounts);
  const bookCurrency = useLedgerStore(s => s.baseCurrency) || openBooksCurrency();
  useLedgerCollections('payments');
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

  const holdingIds = useMemo(() => new Set((accounts || []).filter(isUndepositedFundsAccount).map(a => a.id)), [accounts]);
  const bankAccounts = useMemo(() => (accounts || []).filter(a => resolveAccountRole(a) === 'cash'), [accounts]);
  const waiting = useMemo(() => (payments || []).flatMap(p => {
    const raw = p as typeof p & { depositTransactionId?: string; cashAccountId?: string; entityName?: string };
    const holdingId = raw.depositAccountId || raw.cashAccountId || '';
    if (!holdingIds.has(holdingId) || raw.depositTransactionId || p.status === 'void' || p.direction === 'made') return [];
    // a foreign receipt is shown in its own currency; the total is in the books' currency, at the day's rate it came in at
    const currency = p.currency || bookCurrency;
    const rate = (p as { paymentExchangeRate?: number }).paymentExchangeRate || p.exchangeRate || 1;
    const inBooks = currency === bookCurrency ? p.amountCents : convertMinorUnits(p.amountCents, rate, currency, bookCurrency);
    return [{ id: p.id, number: p.number, contactName: p.contactName || raw.entityName, date: p.date, amountCents: p.amountCents, currency, inBooks, holdingId } as WaitingPayment];
  }), [payments, holdingIds, bookCurrency]);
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
      <form onSubmit={submit} className="max-h-[90vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-6 text-[var(--text)]">
        <div>
          <h2 id={titleId} className="text-lg font-bold">{bankText('deposit.title', 'Make deposit')}</h2>
          <p className="text-xs text-[var(--muted)]">{bankText('deposit.intro', 'Payments received into Undeposited Funds, taken to the bank together.')}</p>
        </div>
        {holdingIds.size === 0 ? (
          <p className="text-sm text-[var(--muted)]">{bankText('deposit.noHolding', 'Add an asset account named “Undeposited Funds” in the Chart of Accounts, then receive payments into it.')}</p>
        ) : (
          <>
            <fieldset className="space-y-2">
              <legend className="text-xs font-bold">{bankText('deposit.waiting', 'Waiting to be deposited')}</legend>
              {waiting.length === 0 && <p className="text-xs text-[var(--muted)]">{bankText('deposit.nothing', 'Nothing is waiting.')}</p>}
              {waiting.map(p => (
                <div key={p.id} className="flex items-center gap-2 text-sm">
                  <input id={`dep-${p.id}`} type="checkbox" checked={chosen.has(p.id)} onChange={() => toggle(p.id)} />
                  <label htmlFor={`dep-${p.id}`} className="flex-1 truncate">{p.date} · {p.contactName || p.number || p.id}</label>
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
        <div className="flex justify-end gap-2">
          <button type="button" onClick={requestClose} className="rounded-lg border border-[var(--line)] px-4 py-2 text-sm">{bankText('action.cancel', 'Cancel')}</button>
          <button type="submit" disabled={busy || holdingIds.size === 0} className="rounded-lg border border-transparent bg-[var(--brass)] px-4 py-2 text-sm font-bold text-[var(--on-brass)] disabled:cursor-not-allowed disabled:border-[var(--line)] disabled:bg-[var(--surface)] disabled:text-[var(--muted)] disabled:opacity-100">{busy ? bankText('deposit.saving', 'Saving…') : bankText('deposit.record', 'Record deposit')}</button>
        </div>
      </form>
    </div>
  );
}
