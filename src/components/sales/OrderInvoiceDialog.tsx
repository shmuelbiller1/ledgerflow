import { listsWords } from '../../locales/both/lists';
import ReportSchedule from '../reporting/ReportSchedule';

import React, { useState } from 'react';
import { X } from 'lucide-react';
import { useDialog } from '../../hooks/useDialog';
import { useGuardedClose } from '../../hooks/useUnsavedChangesGuard';
import { formatCurrency, readAmountCents } from '../../lib/utils';
import { minorToMajor } from '../../lib/currencyMinorUnits';
import { isDefinitiveCommandRefusal } from '../../lib/commandTransport';
import { type OrderPart, type OrderProgress, hasItemLines, orderLineProgress, orderPartInvoice, partCents, partLabel, partProblem } from '../../lib/salesOrders';
import type { Estimate } from '../../types';
import type { Milestone } from '../../lib/milestones';
import { MilestoneSchedule } from './MilestoneSchedule';
import { RowTable } from '../ui/RowTable';
import { estimatesWords } from '../../locales/areas/estimates';
import { useArea } from '../../locales/useArea';

const field = 'w-full px-3 py-2 text-sm bg-[var(--ink)] border border-[var(--line)] rounded-lg text-[var(--text)]';
type Mode = OrderPart['mode'];

/**
 * Invoice part of a sales order (K-04): the rest, a percentage of the order, or an amount. Shows
 * what is already invoiced and the lines the draft invoice will have before it is made. An order
 * with stock items is invoiced by quantity instead (BF-08): how many of each line, so stock and
 * cost move with the units invoiced (the rules: src/lib/salesOrders.ts).
 */
export default function OrderInvoiceDialog({ estimate, progress, currency, onCreate, pendingAttempt, onClose, canWrite = true }: {
  estimate: Estimate;
  canWrite?: boolean;
  progress: OrderProgress;
  currency: string;
  onCreate: (part: OrderPart, milestoneId?: string) => Promise<unknown>;
  pendingAttempt?: { selection: OrderPart; cents: number; milestoneId?: string; invoice: Record<string, unknown>; progress: OrderProgress };
  onClose: () => void;
}) {
  const t = useArea(estimatesWords);
  const byQuantity = hasItemLines(estimate);
  const lines = orderLineProgress(estimate, progress);
  const listText = useArea(listsWords);
  const initialSelection = pendingAttempt?.selection;
  const [mode, setMode] = useState<Mode>(initialSelection?.mode ?? (byQuantity ? 'quantities' : 'rest'));
  const [percent, setPercent] = useState(initialSelection?.mode === 'percent' ? String(initialSelection.percent) : '50');
  const [amount, setAmount] = useState(initialSelection?.mode === 'amount' ? String(minorToMajor(initialSelection.cents, currency)) : '');
  const [quantities, setQuantities] = useState<string[]>(() => initialSelection?.mode === 'quantities' ? initialSelection.quantities.map(String) : lines.map(l => String(l.leftQuantity)));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryLocked, setRetryLocked] = useState(Boolean(pendingAttempt));
  // I-07: leaving with a part chosen but not made asks first, like the invoice and bill forms.
  const [dirty, setDirty] = useState(Boolean(pendingAttempt));
  const guardedClose = useGuardedClose(dirty, t('orderInvoiceDialog.orderInvoice'), onClose);
  const close = () => { if (saving) return; guardedClose(); };
  // V-09: the order's milestone schedule, and the milestone being invoiced now
  const [milestones, setMilestones] = useState<Milestone[]>(() => estimate.milestones || []);
  const [milestone, setMilestone] = useState<Milestone | null>(null);
  const { dialogProps, titleId } = useDialog(close, true);
  const part: OrderPart = mode === 'quantities' ? { mode, quantities: quantities.map(q => (q.trim() === '' ? 0 : Number(q))) }
    : mode === 'rest' ? { mode } : mode === 'percent' ? { mode, percent: Number(percent) } : { mode, cents: readAmountCents(amount, { currency }) ?? 0 };
  const selectedPart = pendingAttempt?.selection ?? part;
  const problem = pendingAttempt ? null : partProblem(part, progress, estimate);
  const cents = pendingAttempt?.cents ?? (problem ? 0 : partCents(part, progress, estimate));
  const calculatedPreview = problem ? [] : orderPartInvoice(estimate, progress, cents, partLabel(part, estimate, progress), part).items || [];
  const preview = pendingAttempt && Array.isArray(pendingAttempt.invoice.items)
    ? pendingAttempt.invoice.items as typeof calculatedPreview : calculatedPreview;
  const locked = retryLocked || Boolean(pendingAttempt);
  const money = (c: number) => formatCurrency(c, currency);

  const create = async () => {
    if (problem || saving) return;
    setSaving(true);
    setError(null);
    try {
      // SF-16: the invoice and its milestone's marking travel in one request; no second write to fail alone.
      const milestoneId = (pendingAttempt ? pendingAttempt.milestoneId : undefined)
        ?? (milestone && part.mode === 'percent' && part.percent === milestone.percent ? milestone.id : undefined);
      await onCreate(selectedPart, milestoneId);
      onClose();
    } catch (failure) {
      // A structured refusal is safe to correct; transport/5xx uncertainty must keep the exact retry locked.
      setRetryLocked(!isDefinitiveCommandRefusal(failure));
      setError(failure instanceof Error && failure.message ? failure.message : t('orderInvoiceDialog.invoiceFailed'));
    } finally {
      setSaving(false);
    }
  };

  const choice = (value: Mode, text: string) => (
    <label className="flex items-center gap-2 cursor-pointer">
      <input type="radio" name="order-part" checked={mode === value} disabled={locked} onChange={() => { setMode(value); setDirty(true); }} />
      {text}
    </label>
  );

  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-md w-full border border-[var(--line)]">
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)]">
          <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{t('orderInvoiceDialog.invoiceOrder', { number: estimate.number || '' })}</h2>
          <button type="button" onClick={close} aria-label={t('orderDeliveryDialog.close')} className="dialog-close p-1 rounded-lg text-[var(--muted)] hover:text-[var(--text)]">
            <X aria-hidden="true" className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 space-y-4 text-sm">
          <p className="text-xs text-[var(--muted)]">
            {estimate.customerName || t('estimatesView.customer2')} {t('orderInvoiceDialog.orderInvoiced', { amount: money(progress.totalCents), amount2: money(progress.invoicedCents) })}
            {progress.invoices.length > 0 && ` (${progress.invoices.map(inv => inv.number || inv.id).join(', ')})`} · <strong className="text-[var(--text)]">{t('orderInvoiceDialog.left', { amount: money(progress.leftCents) })}</strong>
          </p>
          {byQuantity ? (
            <div className="space-y-2">
              <p className="text-xs text-[var(--muted)]">{t('orderInvoiceDialog.orderHasStockItemsSo')}</p>
              <RowTable
                rowHeaderColumn={false}
                caption={(<>{t('orderInvoiceDialog.howManyInvoiceNow')}</>)}
                rows={lines}
                rowKey={line => line.position}
                captionClassName="text-left text-xs font-semibold text-[var(--muted)] mb-1"
                bodyClassName=""
                columns={[
                  { header: t('orderInvoiceDialog.line'), className: "py-0.5 pr-2", headClassName: "text-left font-semibold py-0.5", cell: (line) => (<>{line.description}{line.itemId ? '' : <span className="text-[var(--muted)]"> {t('orderInvoiceDialog.notStockItem')}</span>}</>) },
                  { header: t('orderDeliveryDialog.ordered'), align: 'right', className: "py-0.5 font-mono", headClassName: "font-semibold py-0.5", cell: (line) => line.quantity },
                  { header: t('orderInvoiceDialog.left2'), align: 'right', className: "py-0.5 font-mono", headClassName: "font-semibold py-0.5", cell: (line) => line.leftQuantity },
                  { header: t('orderDeliveryDialog.now'), align: 'right', className: "py-0.5 pl-2", headClassName: "font-semibold py-0.5", cell: (line) => <input aria-label={t('orderInvoiceDialog.howManyInvoiceNow2', { description: line.description || t('orderInvoiceDialog.line2', { position: line.position + 1 }) })} inputMode="decimal" value={quantities[line.position] ?? ''}
                          disabled={line.leftQuantity <= 0 || locked}
                          onChange={e => { setDirty(true); setQuantities(qs => qs.map((q, i) => (i === line.position ? e.target.value : q))); }} className={`input-field ${field} w-20 font-mono text-right`} /> },
                ]}
              />
            </div>
          ) : (
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold text-[var(--muted)] mb-1">{t('orderInvoiceDialog.howMuchInvoiceNow')}</legend>
            <MilestoneSchedule estimate={estimate} milestones={milestones} canWrite={canWrite && !locked} onSaved={setMilestones}
              onPick={m => { setMilestone(m); setDirty(true); setMode('percent'); setPercent(String(m.percent)); }} />
            {choice('rest', t('orderInvoiceDialog.allLeft', { amount: money(progress.leftCents) }))}
            <div className="flex items-center gap-2">
              {choice('percent', t('orderInvoiceDialog.percentageOrder2'))}
              {mode === 'percent' && (
                <input aria-label={t('orderInvoiceDialog.percentageOrder')} inputMode="decimal" value={percent} disabled={locked} onChange={e => { setDirty(true); setPercent(e.target.value); }} className={`input-field ${field} w-20 font-mono text-right`} />
              )}
            </div>
            <div className="flex items-center gap-2">
              {choice('amount', t('orderInvoiceDialog.amount'))}
              {mode === 'amount' && (
                <input aria-label={t('orderInvoiceDialog.amountInvoice', { currency })} inputMode="decimal" value={amount} disabled={locked} onChange={e => { setDirty(true); setAmount(e.target.value); }} className={`input-field ${field} w-28 font-mono text-right`} />
              )}
            </div>
          </fieldset>
          )}
          {pendingAttempt && <p role="status" className="rounded-lg border border-[var(--warn-line)]/40 bg-[var(--warn)]/10 p-3 text-xs text-[var(--text)]">{t('orderInvoiceDialog.previousInvoiceRequestMayHave')}</p>}
          {preview.length > 0 && (
            <ReportSchedule
              caption={listText('list.theDraftInvoice')}
              captionClassName="text-left text-xs font-semibold text-[var(--muted)] mb-1"
              tableClassName="w-full text-xs"
              bodyClassName=""
              rows={preview}
              rowKey={(item) => item.id}
              rowHeaderClassName="font-normal text-start"
              headRowClassName="sr-only"
              footer={
                <tr className="border-t border-[var(--line)] font-semibold">
                  <td className="py-0.5">{t('estimateLinesEditor.total')}</td>
                  <td className="py-0.5 text-right font-mono">{money(cents)}</td>
                </tr>
              }
              columns={[
                {
                  header: listText('list.description'),
                  headClassName: 'sr-only', className: 'py-0.5 pr-2',
                  cell: (item) => (
                    <>
                      {item.description}
                      {byQuantity ? ` × ${item.quantity}` : ''}
                    </>
                  ),
                },
                { header: listText('list.amount'), headClassName: 'sr-only', className: 'py-0.5 text-right font-mono', cell: (item) => money(item.amountCents) },
              ]}
            />
          )}
          {/* WCAG AA: rose-600 on the dialog's panel is 4.22:1; rose-700 reaches 6.3:1 and keeps
              the error readable in light and dark themes. */}
          {problem && <p role="alert" className="text-xs font-semibold text-[var(--neg)]">{problem}</p>}
          {error && <p role="alert" className="text-xs font-semibold text-[var(--neg)]">{error}</p>}
          <p className="text-xs text-[var(--muted)]">{t('orderInvoiceDialog.savedAsDraftReviewSales')}</p>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={close} className="px-3 py-2 text-[var(--muted)] link-affordance">{t('estimateDepositDialog.cancel')}</button>
            <button type="button" onClick={() => void create()} disabled={Boolean(problem) || saving} aria-busy={saving || undefined} aria-label={t('orderInvoiceDialog.createInvoice', { amount: money(cents) })}
              className="px-4 py-2 rounded-lg bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] font-semibold disabled:opacity-50">
              {saving ? t('orderInvoiceDialog.creating') : t('orderInvoiceDialog.createInvoice', { amount: money(cents) })}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
