import React, { useState } from 'react';
import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { resolveAccountRole } from '../../../lib/accountUtils';
import { addDaysYMD, workspaceToday } from '../../../lib/calendarDate';
import { formatDecimal, formatMoney, parseAmountToCents } from '../../../lib/moneyFormat';
import { amountStep, formatDate } from '../../../lib/utils';
import { salesWords } from '../../../locales/areas/sales';
import { useArea } from '../../../locales/useArea';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useUIStore } from '../../../stores/useUIStore';
import type { Invoice } from '../../../types';
import { chargedFor, feesFor, LATE_FEE, lastTerms, lateDaysToCharge, lateFeeCents, lateFeeMark, type LateDays, type LateFeeMark } from '../domain/lateFee';

const shown = (bps: number) => String(bps / 100);
/** 12 or 12.5 percent as hundredths; null for anything else */
const readBps = (text: string): number | null => {
  const value = text.trim().replace(',', '.');
  if (!value) return 0;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(value)) return null;
  const [whole, part = ''] = value.split('.');
  return Number(`${whole}${part.padEnd(2, '0')}`);
};

interface DialogProps { invoice: Invoice; currency: string; late: LateDays; today: string; onPrepare: (draft: Partial<Invoice>) => void; onClose: () => void }

function LateFeeDialog({ invoice, currency, late, today, onPrepare, onClose }: DialogProps) {
  const words = useArea(salesWords);
  const invoices = useLedgerStore(s => s.invoices);
  const accounts = useLedgerStore(s => s.accounts);
  const capped = useLedgerStore(s => Boolean(s.truncatedCollections?.invoices));
  const [first] = useState(() => {
    const usual = lastTerms(invoices, currency);
    // the fixed amount is asked once for an invoice; later only the added days
    const fixed = usual && chargedFor(invoice.id, invoices).length === 0 ? usual.fixedCents : 0;
    return { percent: usual?.yearlyBps ? shown(usual.yearlyBps) : '', fixed: fixed ? formatDecimal(fixed, currency) : '' };
  });
  const [percent, setPercent] = useState(first.percent);
  const [fixed, setFixed] = useState(first.fixed);
  const yearlyBps = readBps(percent);
  // a number box also takes "1e3", which no person means here
  const fixedCents = !fixed.trim() ? 0 : /^[\d.]+$/.test(fixed.trim()) ? parseAmountToCents(fixed, { currency }) : Number.NaN;
  const valid = yearlyBps !== null && Number.isSafeInteger(fixedCents) && fixedCents >= 0;
  const fee = valid ? lateFeeCents(late, { yearlyBps, fixedCents }) : 0;
  const close = useGuardedClose(percent !== first.percent || fixed !== first.fixed, words('lateFee.title'), onClose);
  const { dialogProps, titleId } = useDialog(close);
  const number = invoice.number || invoice.id;

  const prepare = (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid || fee <= 0) return;
    const before = [...invoices].filter(i => lateFeeMark(i) && i.status !== 'void').sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
    const income = accounts.filter(a => !a.isArchived && resolveAccountRole(a) === 'revenue');
    const names = words('lateFee.accountWords').toLowerCase().split(',').map(word => word.trim());
    const accountId = income.find(a => a.id === before?.items?.[0]?.accountId)?.id || income.find(a => names.some(word => a.name.toLowerCase().includes(word)))?.id || '';
    const mark: LateFeeMark = { invoiceId: invoice.id, from: late.from, through: late.through, yearlyBps, fixedCents };
    onPrepare({
      customerId: invoice.customerId, customerName: invoice.customerName, currency, date: today, dueDate: today,
      paymentTerms: 'due_on_receipt', status: 'pending', taxRate: 0,
      metadata: { [LATE_FEE]: mark },
      items: [{
        id: crypto.randomUUID(), quantity: 1, rateCents: fee, amountCents: fee, accountId,
        description: yearlyBps > 0
          ? words('lateFee.lineDays', { number, from: formatDate(addDaysYMD(late.from, 1)), to: formatDate(late.through), percent: shown(yearlyBps) })
          : words('lateFee.line', { number }),
      }],
    });
    onClose();
  };

  const label = 'block text-xs font-semibold text-[var(--text)] mb-1';
  const field = 'w-full px-3 py-2 text-sm bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]';
  return (
    <div {...dialogProps} className="fixed inset-0 z-[220] flex items-center justify-center bg-black/50 p-4">
      <form onSubmit={prepare} className="w-full max-w-md max-h-full overflow-y-auto rounded-xl bg-[var(--panel)] border border-[var(--line)] shadow-xl p-6 space-y-4">
        <div>
          <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{words('lateFee.title')}</h2>
          {late.parts.filter(part => part.days > 0).map(part => <p key={part.from} className="text-sm text-[var(--muted)] mt-1">{words('lateFee.owed', { number, amount: formatMoney(part.openCents, currency), days: String(part.days), from: formatDate(part.from), to: formatDate(late.through) })}</p>)}
        </div>
        <p className="text-sm text-[var(--muted)]">{words('lateFee.agreed')}</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="late-fee-percent" className={label}>{words('lateFee.percent')}</label>
            <input id="late-fee-percent" inputMode="decimal" value={percent} aria-invalid={yearlyBps === null} onChange={e => setPercent(e.target.value)} className={`input-field ${field}`} />
          </div>
          <div>
            <label htmlFor="late-fee-fixed" className={label}>{words('lateFee.fixed', { currency })}</label>
            <input id="late-fee-fixed" type="number" inputMode="decimal" min="0" step={amountStep(currency)} value={fixed} aria-invalid={!Number.isSafeInteger(fixedCents)} onChange={e => setFixed(e.target.value)} className={`input-field ${field}`} />
          </div>
        </div>
        <p role="status" className="text-sm font-semibold text-[var(--text)]">
          {yearlyBps === null ? words('lateFee.percentWrong') : words('lateFee.total', { amount: formatMoney(fee, currency) })}
        </p>
        <p className="text-xs text-[var(--muted)]">{words('lateFee.what')}{capped ? ` ${words('lateFee.capped')}` : ''}</p>
        <div className="flex justify-end gap-3 pt-2">
          <button type="button" onClick={close} className="btn-quiet">{words('lateFee.cancel')}</button>
          <button type="submit" disabled={!valid || fee <= 0} className="btn-primary">{words('lateFee.prepare')}</button>
        </div>
      </form>
    </div>
  );
}

/** On an invoice past its day: the fees already made for it, and making one. */
export function LateFeeOffer({ invoice, currency, canEdit, onPrepare }: { invoice: Invoice; currency: string; canEdit: boolean; onPrepare: (draft: Partial<Invoice>) => void }) {
  const words = useArea(salesWords);
  const invoices = useLedgerStore(s => s.invoices);
  const openRecord = useUIStore(s => s.openRecord);
  const [open, setOpen] = useState(false);
  useLedgerCollections('invoices', 'accounts');
  const today = workspaceToday();
  const late = lateDaysToCharge(invoice, invoices, today);
  const fees = feesFor(invoice.id, invoices);
  if (!late && fees.length === 0) return null;
  return (
    <div>
      <p className="text-xs text-[var(--muted)] mb-1">{words('lateFee.title')}</p>
      {fees.map(({ invoice: fee, mark }) => (
        <button key={fee.id} type="button" onClick={() => openRecord({ type: 'invoice', id: fee.id })} className="block text-start text-sm font-semibold text-[var(--brass-text)] hover:underline">
          {words(fee.status === 'draft' ? 'lateFee.madeDraft' : 'lateFee.made', { number: fee.number || fee.id, amount: formatMoney(fee.amountCents || 0, fee.currency || currency), to: formatDate(mark.through) })}
        </button>
      ))}
      {canEdit && late && late.days > 0 && <button type="button" onClick={() => setOpen(true)} className="btn-tonal">{words('lateFee.add')}</button>}
      {open && late && <LateFeeDialog invoice={invoice} currency={currency} late={late} today={today} onPrepare={onPrepare} onClose={() => setOpen(false)} />}
    </div>
  );
}
