import { getIdToken } from '../../firebase';
import { runCommand } from '../../lib/runCommand';
import React, { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Wallet } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { formatCurrency, formatDecimal, getLocalDateISO, readAmountCents, formatDate } from '../../lib/utils';
import { applicableDocuments, suggestApplication, unappliedPayments, type AdvancePayment, type ApplicableDocument } from '../../lib/advancePayments';
import { contactsWords } from '../../locales/areas/contacts';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';


/**
 * Money a customer paid before the invoice (a deposit) or paid to a vendor before the bill (a prepayment)
 * that is not applied yet (BE-12, K-18): shown on the contact page with "Apply", which fills the open
 * invoices/bills oldest first; the amounts can be changed before applying.
 */
export default function UnappliedPayments({ side, partyId, scopedWorkspaceId }: { side: 'customer' | 'vendor'; partyId: string; scopedWorkspaceId?: string | null }) {
  const t = useArea(contactsWords);
  const received = side === 'customer';
  const allPayments = useLedgerStore(s => s.payments);
  const allInvoices = useLedgerStore(s => s.invoices);
  const allBills = useLedgerStore(s => s.bills);
  const payments = useMemo(() => (scopedWorkspaceId === undefined ? allPayments : allPayments.filter(p => p.workspaceId === scopedWorkspaceId)) as unknown as AdvancePayment[], [allPayments, scopedWorkspaceId]);
  const invoices = useMemo(() => (scopedWorkspaceId === undefined ? allInvoices : allInvoices.filter(i => i.workspaceId === scopedWorkspaceId)) as unknown as ApplicableDocument[], [allInvoices, scopedWorkspaceId]);
  const bills = useMemo(() => (scopedWorkspaceId === undefined ? allBills : allBills.filter(b => b.workspaceId === scopedWorkspaceId)) as unknown as ApplicableDocument[], [allBills, scopedWorkspaceId]);
  useLedgerCollections('payments', received ? 'invoices' : 'bills');
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const baseCurrency = useBookCurrency();
  const role = useCurrentRole();
  const canApply = role === 'owner' || role === 'accountant' || role === 'bookkeeper';
  const [openId, setOpenId] = useState<string | null>(null);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  // what the server says is left after applying, until the live update brings the payment itself
  const [leftAfter, setLeftAfter] = useState<Record<string, number>>({});

  const waiting = useMemo(
    () => unappliedPayments(payments || [], partyId, received ? 'received' : 'made')
      .map(p => ({ ...p, unappliedCents: Math.min(Number(p.unappliedCents) || 0, leftAfter[p.id] ?? Infinity) }))
      .filter(p => p.unappliedCents > 0),
    [payments, partyId, received, leftAfter],
  );
  const open = waiting.find(p => p.id === openId);
  const documents = useMemo(
    () => (open ? applicableDocuments(open, (received ? invoices : bills) || [], partyId, baseCurrency) : []),
    [open, received, invoices, bills, partyId, baseCurrency],
  );
  if (waiting.length === 0) return null;

  const docWord = received ? 'invoice' : 'bill';
  const start = (p: AdvancePayment & { unappliedCents: number }) => {
    const docs = applicableDocuments(p, (received ? invoices : bills) || [], partyId, baseCurrency);
    const suggested = suggestApplication(p.unappliedCents, docs.map(d => ({ id: d.doc.id, dueCents: d.dueCents })));
    setAmounts(Object.fromEntries(Object.entries(suggested).map(([id, cents]) => [id, formatDecimal(cents, p.currency || baseCurrency)])));
    setOpenId(p.id);
  };
  const currency = open?.currency || baseCurrency;
  // MU-01: amounts are typed in the payment's currency, so its own minor units
  const chosen = documents
    .map(d => ({ documentId: d.doc.id, documentType: docWord as 'invoice' | 'bill', amountCents: readAmountCents(amounts[d.doc.id], { currency }) ?? 0, dueCents: d.dueCents }))
    .filter(a => a.amountCents > 0);
  // a typed amount that is not an amount ('1.2.3') is refused, not dropped as if left blank
  const badAmount = documents.some(d => (amounts[d.doc.id] || '').trim() !== '' && readAmountCents(amounts[d.doc.id], { currency }) === null);
  const total = chosen.reduce((sum, a) => sum + a.amountCents, 0);
  const tooMuch = open ? total > open.unappliedCents : false;
  const overDue = chosen.find(a => a.amountCents > a.dueCents);

  const apply = async () => {
    if (!open || busy) return;
    if (badAmount) return toast.error(t('unappliedPayments.oneAmountsNotNumberCorrect'));
    if (chosen.length === 0) return toast.error(received ? t('unappliedPayments.enterAmountLeastOneInvoice') : t('unappliedPayments.enterAmountLeastOneBill'));
    if (tooMuch || overDue) return;
    setBusy(true);
    try {
      const token = await getIdToken().catch(() => null);
      const data = await runCommand<{ data?: { unappliedCents?: number } }>({
        path: `/api/v1/payments/${encodeURIComponent(open.id)}/apply`,
        method: 'POST',
        token,
        body: { workspaceId, date: getLocalDateISO(), allocations: chosen.map(({ dueCents: _due, ...a }) => a) },
      });
      const left = Number(data.data?.unappliedCents);
      setLeftAfter(prev => ({ ...prev, [open.id]: Number.isFinite(left) ? left : open.unappliedCents - total }));
      toast.success(t('unappliedPayments.applied', { amount: formatCurrency(total, currency) }));
      setOpenId(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby={`unapplied-${partyId}`} className="rounded-xl border border-[var(--warn-line)] dark:border-[var(--warn-line)] bg-[var(--warn-soft)] p-4 space-y-3">
      <h2 id={`unapplied-${partyId}`} className="font-bold text-sm flex items-center gap-2 text-[var(--text)]">
        <Wallet className="w-4 h-4 text-[var(--warn)]" aria-hidden="true" />
        {received ? t('unappliedPayments.paidAdvanceNotAppliedInvoice') : t('unappliedPayments.paidAdvanceNotAppliedBill')}
      </h2>
      <ul className="space-y-2">
        {waiting.map(p => (
          <li key={p.id} className="text-sm">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-[var(--muted)]">{formatDate(p.date?.slice(0, 10))} · {p.number || t('unappliedPayments.payment')}</span>
              <span className="font-mono font-bold">{t('unappliedPayments.unapplied', { amount: formatCurrency(p.unappliedCents, p.currency || baseCurrency) })}</span>
              {canApply && openId !== p.id && (
                <button type="button" onClick={() => start(p)} className="text-[var(--brass-text)] dark:text-[var(--brass-text)] font-semibold link-affordance">
                  {received ? t('unappliedPayments.applyInvoices') : t('unappliedPayments.applyBills')}
                </button>
              )}
            </div>
            {openId === p.id && (
              <div className="mt-2 space-y-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3">
                {documents.length === 0 ? (
                  <p className="text-xs text-[var(--muted)]">{received ? t('unappliedPayments.noOpenInvoicesApplyOnce', { currency: p.currency || baseCurrency }) : t('unappliedPayments.noOpenBillsApplyOnce', { currency: p.currency || baseCurrency })}</p>
                ) : documents.map(({ doc, dueCents }) => (
                  <div key={doc.id} className="flex items-center gap-2">
                    <label htmlFor={`apply-${p.id}-${doc.id}`} className="flex-1 truncate">
                      {doc.number || doc.id} {t('unappliedPayments.dueOpen', { dueDate: formatDate(doc.dueDate?.slice(0, 10)) || formatDate(doc.date?.slice(0, 10)) || '—', amount: formatCurrency(dueCents, doc.currency || baseCurrency) })}
                    </label>
                    <input
                      id={`apply-${p.id}-${doc.id}`}
                      inputMode="decimal"
                      value={amounts[doc.id] || ''}
                      onChange={e => setAmounts(prev => ({ ...prev, [doc.id]: e.target.value }))}
                      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void apply(); } }}
                      disabled={busy}
                      className="input-field w-28 p-1 text-right font-mono bg-[var(--panel)] border border-[var(--line)] rounded"
                      placeholder={formatDecimal(0, currency)}
                    />
                  </div>
                ))}
                {tooMuch && <p role="alert" className="text-xs text-[var(--neg)]">{t('unappliedPayments.moreThanLeftPayment', { amount: formatCurrency(p.unappliedCents, currency) })}</p>}
                {overDue && <p role="alert" className="text-xs text-[var(--neg)]">{received ? t('unappliedPayments.moreThanOpenInvoice') : t('unappliedPayments.moreThanOpenBill')}</p>}
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void apply()}
                    disabled={busy || documents.length === 0 || tooMuch || Boolean(overDue) || total === 0}
                    aria-busy={busy}
                    className="rounded-lg bg-[var(--brass)] px-3 py-1.5 text-xs font-bold text-[var(--on-brass)] disabled:opacity-50"
                  >
                    {busy ? t('unappliedPayments.applying') : t('unappliedPayments.apply', { amount: formatCurrency(total, currency) })}
                  </button>
                  <button type="button" onClick={() => setOpenId(null)} className="text-xs text-[var(--muted)] link-affordance">{t('mergePartyDialog.cancel')}</button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
