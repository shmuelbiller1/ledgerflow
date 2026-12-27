/**
 * #1319 seller billing panel.
 *
 * Shows the seller's provisioned Path A client books and metering snapshots, lets the seller enter
 * their OWN rate plan, preview usage and save an unsaved snapshot. It never chooses a price, saves
 * or sends an invoice, or charges money. Preview is read-only; a saved snapshot stays a metering
 * record with invoiceId null and chargeStatus 'not_charged'.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { commonWords } from '../../locales/areas/common';

import { toast } from 'sonner';
import { Receipt, Users, RefreshCw } from 'lucide-react';
import { runCommand } from '../../lib/runCommand';
import { BRAND } from '../../config/brand';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import { readAmountCents } from '../../lib/moneyFormat';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import type { WorkspaceGroup } from '../../lib/workspaceGroups';
import { RowTable } from '../ui/RowTable';
import { adminWords } from '../../locales/areas/admin';
import { useArea } from '../../locales/useArea';

interface SellerClient { id: string; name: string; currency: string; createdAt?: string | null }
interface SellerRun { id: string; period: string; workspaceIds: string[]; subtotalMinor: number; currency: string; invoiceId: null; chargeStatus: string }
interface SellerUsage { independentBooks: number; pathBWorkspaces: number; worldValues: number; billableSeats: number; chargeableSeats: number; distinctSeats: number }
interface Preview {
  usage: SellerUsage;
  lines: Array<{ description: string; quantity: number; rateMinor: number; amountMinor: number }>;
  subtotalMinor: number;
  currency: string;
  workspaceIds: string[];
  chargeStatus: string;
  draft: { amountCents?: number; taxAmountCents?: number; lineSumCents?: number };
}

const field = 'w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2';

function previousMonth(): string {
  const [year, month] = new Date().toISOString().slice(0, 7).split('-').map(Number);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}

export default function SellerBillingPanel() {
  const t = useArea(adminWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const role = useCurrentRole();
  const canManage = role === 'owner';
  const canRead = canManage || role === 'accountant';
  const [clients, setClients] = useState<SellerClient[]>([]);
  const [runs, setRuns] = useState<SellerRun[]>([]);
  const [groups, setGroups] = useState<WorkspaceGroup[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [currency, setCurrency] = useState(workspace?.currency ?? '');
  const [perBook, setPerBook] = useState('');
  const [perSeat, setPerSeat] = useState('');
  const [includedSeats, setIncludedSeats] = useState('0');
  const [taxPercent, setTaxPercent] = useState('0');
  const [groupId, setGroupId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [period, setPeriod] = useState(previousMonth());
  const [autoRun, setAutoRun] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCurrency, setNewCurrency] = useState(workspace?.currency ?? '');
  const today = getLocalDateISO();

  const load = useCallback(async () => {
    if (!workspaceId || !canRead) return;
    setBusy('load'); setError('');
    try {
      const q = encodeURIComponent(workspaceId);
      const [c, r, g] = await Promise.all([
        runCommand<{ clients?: SellerClient[] }>({ path: `/api/v1/seller/clients?workspaceId=${q}` }),
        runCommand<{ runs?: SellerRun[] }>({ path: `/api/v1/seller/billing-runs?workspaceId=${q}` }),
        runCommand<{ groups?: WorkspaceGroup[] }>({ path: '/api/v1/account/groups' }),
      ]);
      setClients(c.clients || []); setRuns(r.runs || []); setGroups(g.groups || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setBusy(''); }
  }, [workspaceId, canRead]);
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => { if (live) void load(); });
    return () => { live = false; };
  }, [load]);

  const parsedPlan = useMemo(() => {
    const ccy = currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(ccy)) return { problem: t('sellerBillingPanel.chooseThreeLetterCurrency') } as const;
    const bookText = perBook.trim();
    const seatText = perSeat.trim();
    const bookMinor = bookText ? readAmountCents(bookText, { currency: ccy }) : undefined;
    const seatMinor = seatText ? readAmountCents(seatText, { currency: ccy }) : undefined;
    if (bookText && bookMinor === null) return { problem: t('sellerBillingPanel.typePerBookFeeAs') } as const;
    if (seatText && seatMinor === null) return { problem: t('sellerBillingPanel.typePerSeatFeeAs') } as const;
    if ((bookMinor ?? 0) <= 0 && (seatMinor ?? 0) <= 0) return { problem: t('sellerBillingPanel.enterYourOwnPerBook') } as const;
    const included = Number(includedSeats);
    if (!Number.isInteger(included) || included < 0) return { problem: t('sellerBillingPanel.includedSeatsMustBeWhole') } as const;
    const tax = Number(taxPercent);
    if (!Number.isFinite(tax) || tax < 0 || tax > 100) return { problem: t('sellerBillingPanel.taxMustBeBetween0') } as const;
    return {
      plan: {
        currency: ccy,
        ...(bookMinor ? { perBookMinor: bookMinor } : {}),
        ...(seatMinor ? { perSeatMinor: seatMinor } : {}),
        includedSeatsPerBook: included,
        taxPercent: tax,
      },
    } as const;
  }, [currency, perBook, perSeat, includedSeats, taxPercent, t]);

  const inputBase = () => {
    if (!('plan' in parsedPlan)) return null;
    return {
      plan: parsedPlan.plan,
      ...(groupId ? { groupId } : {}),
      ...(customerId.trim() ? { customerId: customerId.trim() } : {}),
      ...(customerName.trim() ? { customerName: customerName.trim() } : { customerName: 'Client' }),
      date: today, dueDate: today,
    };
  };

  const doPreview = async () => {
    const input = inputBase();
    if (!input) { setError(('problem' in parsedPlan && parsedPlan.problem) || t('sellerBillingPanel.checkPlan')); return; }
    setBusy('preview'); setError('');
    try {
      const data = await runCommand<{ data?: Preview }>({ path: '/api/v1/commands/seller.meteringpreview', method: 'POST', body: { workspaceId, input } });
      setPreview(data.data || null);
    } catch (err) { setPreview(null); setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(''); }
  };

  const savePlan = async (): Promise<boolean> => {
    const input = inputBase();
    if (!input) { setError(('problem' in parsedPlan && parsedPlan.problem) || t('sellerBillingPanel.checkPlan')); return false; }
    setBusy('save-plan'); setError('');
    try {
      await runCommand({ path: '/api/v1/commands/seller.saveplan', method: 'POST', body: { workspaceId, input: { plan: input.plan, autoRun, ...(groupId ? { groupId } : {}), ...(customerId.trim() ? { customerId: customerId.trim() } : {}), ...(customerName.trim() ? { customerName: customerName.trim() } : {}) } } });
      toast.success(t('sellerBillingPanel.yourRatePlanWasSaved'));
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); return false; } finally { setBusy(''); }
  };

  const saveSnapshot = async (): Promise<boolean> => {
    const input = inputBase();
    if (!input) { setError(('problem' in parsedPlan && parsedPlan.problem) || t('sellerBillingPanel.checkPlan')); return false; }
    if (!/^\d{4}-\d{2}$/.test(period)) { setError(t('sellerBillingPanel.periodMustBeYyyyMm')); return false; }
    if (!customerId.trim()) { setError(t('sellerBillingPanel.enterCustomerIdDraftPrepared')); return false; }
    setBusy('snapshot'); setError('');
    try {
      await runCommand({
        path: '/api/v1/commands/seller.meteringrun', method: 'POST',
        body: { workspaceId, input: { ...input, customerId: customerId.trim(), period } },
        headers: { 'Idempotency-Key': `seller-run-${workspaceId}-${period}` },
      });
      toast.success(t('sellerBillingPanel.meteringSnapshotSavedDraftRecord'));
      await load();
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); return false; } finally { setBusy(''); }
  };

  const provisionClient = async () => {
    const name = newName.trim();
    if (name.length < 2) { setError(t('sellerBillingPanel.clientBookNameNeedsLeast')); return; }
    if (!/^[A-Za-z]{3}$/.test(newCurrency.trim())) { setError(t('sellerBillingPanel.currencyMustBeThreeLetters')); return; }
    setBusy('provision'); setError('');
    try {
      await runCommand({
        path: '/api/v1/commands/seller.provisionclient', method: 'POST',
        body: { workspaceId, input: { name, currency: newCurrency.trim().toUpperCase(), ...(groupId ? { groupId } : {}) } },
        headers: { 'Idempotency-Key': `seller-provision-${workspaceId}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${newCurrency.toUpperCase()}` },
      });
      setNewName('');
      toast.success(t('sellerBillingPanel.clientBookCreatedNoPlan'));
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(''); }
  };

  if (!canRead) return null;

  return (
    <section aria-labelledby="seller-billing-title" className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 id="seller-billing-title" className="text-base font-bold flex items-center gap-2 text-[var(--text)]">
            <Receipt aria-hidden="true" size={17} className="text-[var(--brass-text)]" /> {t('sellerBillingPanel.sellerBillingPath')}
          </h3>
          <p className="text-sm text-[var(--muted)]">
            {t('sellerBillingPanel.meterYourOwnClientBooks', { name: BRAND.name })}
          </p>
        </div>
        <button type="button" onClick={() => void load()} disabled={busy !== ''} aria-busy={busy !== '' || undefined} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--line)] px-3 text-sm font-semibold disabled:opacity-50">
          <RefreshCw aria-hidden="true" size={15} /> {busy === 'load' ? t('adminOperationsPanel.loading') : t('adminOperationsPanel.refresh')}
        </button>
      </header>

      {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}

      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3">
        <h4 className="font-semibold flex items-center gap-2 text-[var(--text)]"><Users aria-hidden="true" size={15} /> {t('sellerBillingPanel.clientBooks', { count: clients.length })}</h4>
        {clients.length === 0
          ? <p className="text-sm text-[var(--muted)]">{t('sellerBillingPanel.noProvisionedClientBooksYet')}</p>
          : <ul className="text-sm divide-y divide-[var(--line)]">{clients.map(c => <li key={c.id} className="py-1 flex justify-between gap-2"><span>{c.name}</span><span className="font-mono text-[var(--muted)]">{c.currency} · {c.id}</span></li>)}</ul>}
        <div className="grid gap-2 sm:grid-cols-3" hidden={!canManage}>
          <label className="text-sm space-y-1"><span className="block font-medium">{t('sellerBillingPanel.newClientBook')}</span><input aria-label={t('sellerBillingPanel.newClientBookName')} value={newName} onChange={e => setNewName(e.target.value)} className={`input-field ${field}`} /></label>
          <label className="text-sm space-y-1"><span className="block font-medium">{t('sellerBillingPanel.currency')}</span><input aria-label={t('sellerBillingPanel.newClientCurrency')} value={newCurrency} maxLength={3} onChange={e => setNewCurrency(e.target.value.toUpperCase())} className={`input-field ${field}`} /></label>
          <div className="flex items-end"><button type="button" onClick={() => void provisionClient()} disabled={busy !== ''} aria-busy={busy === 'provision' || undefined} className="btn-tonal rounded-xl px-4 text-sm font-semibold disabled:opacity-50">{busy === 'provision' ? t('sellerBillingPanel.provisioningClientBook') : t('sellerBillingPanel.provisionClientBook')}{busy === 'provision' && <span className="sr-only">{commonWords.t('loading')}</span>}</button></div>
        </div>
        <p className="text-xs text-[var(--muted)]" hidden={!canManage}>{t('sellerBillingPanel.youRemainOwnerNoPlan')}</p>
      </div>

      {!canManage && <p role="note" className="text-sm text-[var(--muted)]">{t('sellerBillingPanel.onlyOwnerCanChangeSettings')}</p>}
      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3" hidden={!canManage}>
        <h4 className="font-semibold text-[var(--text)]">{t('sellerBillingPanel.yourRatePlanCallerSupplied', { name: BRAND.name })}</h4>
        <div className="grid gap-3 sm:grid-cols-4">
          <label className="text-sm space-y-1"><span className="block font-medium">{t('sellerBillingPanel.currency')}</span><input aria-label={t('sellerBillingPanel.sellerPlanCurrency')} value={currency} maxLength={3} onChange={e => setCurrency(e.target.value.toUpperCase())} className={`input-field ${field}`} /></label>
          <label className="text-sm space-y-1"><span className="block font-medium">{t('sellerBillingPanel.perBook')}</span><input aria-label={t('sellerBillingPanel.perBookFee')} inputMode="decimal" value={perBook} onChange={e => setPerBook(e.target.value)} className={`input-field ${field}`} /></label>
          <label className="text-sm space-y-1"><span className="block font-medium">{t('sellerBillingPanel.perSeat')}</span><input aria-label={t('sellerBillingPanel.perSeatFee')} inputMode="decimal" value={perSeat} onChange={e => setPerSeat(e.target.value)} className={`input-field ${field}`} /></label>
          <label className="text-sm space-y-1"><span className="block font-medium">{t('sellerBillingPanel.includedSeatsPerBook')}</span><input aria-label={t('sellerBillingPanel.includedSeatsPerBook')} inputMode="numeric" value={includedSeats} onChange={e => setIncludedSeats(e.target.value)} className={`input-field ${field}`} /></label>
          <label className="text-sm space-y-1"><span className="block font-medium">{t('sellerBillingPanel.tax')}</span><input aria-label={t('sellerBillingPanel.sellerTaxPercent')} inputMode="decimal" value={taxPercent} onChange={e => setTaxPercent(e.target.value)} className={`input-field ${field}`} /></label>
          <label className="text-sm space-y-1"><span className="block font-medium">{t('sellerBillingPanel.groupScopeOptional')}</span>
            <select aria-label={t('sellerBillingPanel.sellerGroupScope')} value={groupId} onChange={e => setGroupId(e.target.value)} className={`input-field ${field}`}>
              <option value="">{t('sellerBillingPanel.allClientsProvisionedWorkspace')}</option>
              {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </label>
          <label className="text-sm space-y-1"><span className="block font-medium">{t('sellerBillingPanel.period')}</span><input aria-label={t('sellerBillingPanel.meteringPeriod')} value={period} maxLength={7} placeholder="YYYY-MM" onChange={e => setPeriod(e.target.value)} className={`input-field ${field}`} /></label>
          <label className="text-sm space-y-1"><span className="block font-medium">{t('sellerBillingPanel.customerIdSnapshot')}</span><input aria-label={t('sellerBillingPanel.customerId')} value={customerId} onChange={e => setCustomerId(e.target.value)} className={`input-field ${field}`} /></label>
          <label className="text-sm space-y-1"><span className="block font-medium">{t('sellerBillingPanel.customerNameOptional')}</span><input aria-label={t('sellerBillingPanel.customerName')} value={customerName} onChange={e => setCustomerName(e.target.value)} className={`input-field ${field}`} /></label>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={autoRun} onChange={e => setAutoRun(e.target.checked)} /> {t('sellerBillingPanel.dailyJobSavesMeteringSnapshot')}</label>
        {'problem' in parsedPlan && <p className="text-xs text-[var(--muted)]">{parsedPlan.problem}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void doPreview()} disabled={busy !== '' || !('plan' in parsedPlan)} aria-busy={busy === 'preview' || undefined} className="btn-tonal text-sm font-semibold disabled:opacity-50">{busy === 'preview' ? t('sellerBillingPanel.previewingUsage') : t('sellerBillingPanel.previewUsageDraft')}{busy === 'preview' && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
          <button type="button" onClick={() => void savePlan()} disabled={busy !== '' || !('plan' in parsedPlan)} aria-busy={busy === 'save-plan' || undefined} className="btn-tonal text-sm font-semibold disabled:opacity-50">{busy === 'save-plan' ? t('sellerBillingPanel.savingRatePlan') : t('sellerBillingPanel.saveMyRatePlan')}</button>
          <button type="button" onClick={() => void saveSnapshot()} disabled={busy !== '' || !('plan' in parsedPlan)} aria-busy={busy === 'snapshot' || undefined} className="min-h-11 rounded-xl bg-[var(--text)] px-4 text-sm font-semibold text-[var(--surface)] disabled:opacity-50">{busy === 'snapshot' ? t('sellerBillingPanel.savingSnapshot') : t('sellerBillingPanel.saveMeteringSnapshot')}</button>
        </div>
      </div>

      {preview && (
        <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2 text-sm">
          <h4 className="font-semibold text-[var(--text)]">{t('sellerBillingPanel.previewNotSavedNotSent')}</h4>
          <p className="text-[var(--muted)]">
            {t('sellerBillingPanel.independentBookSBillableSeat', { independentBooks: preview.usage.independentBooks, billableSeats: preview.usage.billableSeats, chargeableSeats: preview.usage.chargeableSeats, worldValues: preview.usage.worldValues })}
          </p>
          <RowTable
            caption={t('sellerBillingPanel.previewChargeLines')}
            rows={preview.lines}
            rowKey={l => `${l.description}-${l.quantity}-${l.amountMinor}`}
            tableClassName="w-full text-sm"
            headRowClassName="sr-only"
            rowClassName="border-t border-[var(--line)]"
            columns={[
              { header: t('sellerBillingPanel.description'), headClassName: 'sr-only', className: 'py-1', cell: l => l.description },
              { header: t('sellerBillingPanel.quantityRate'), align: 'right', headClassName: 'sr-only', className: 'py-1 font-mono tabular-nums', cell: l => <>{l.quantity} × {formatCurrency(l.rateMinor, preview.currency)}</> },
              { header: t('sellerBillingPanel.amount'), align: 'right', headClassName: 'sr-only', className: 'py-1 font-mono tabular-nums', cell: l => formatCurrency(l.amountMinor, preview.currency) },
            ]}
            footer={<>
              <tr className="border-t border-[var(--line)] font-semibold">
                <td className="py-1" colSpan={2}>{t('sellerBillingPanel.subtotal')}</td>
                <td className="py-1 text-end font-mono tabular-nums">{formatCurrency(preview.subtotalMinor, preview.currency)}</td>
              </tr>
              {typeof preview.draft.amountCents === 'number' && (
                <tr><td className="py-1" colSpan={2}>{t('sellerBillingPanel.draftTotalTaxUnsaved')}</td><td className="py-1 text-end font-mono tabular-nums">{formatCurrency(preview.draft.amountCents, preview.currency)}</td></tr>
              )}
            </>}
          />
        </div>
      )}

      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2">
        <h4 className="font-semibold text-[var(--text)]">{t('sellerBillingPanel.savedMeteringSnapshots', { count: runs.length })}</h4>
        {runs.length === 0
          ? <p className="text-sm text-[var(--muted)]">{t('sellerBillingPanel.noMeteringSnapshotsYet')}</p>
          : <ul className="text-sm divide-y divide-[var(--line)]">{runs.map(r => (
            <li key={r.id} className="py-1 flex flex-wrap justify-between gap-2">
              <span>{t('sellerBillingPanel.bookS', { period: r.period, count: r.workspaceIds.length })}</span>
              <span className="font-mono tabular-nums">{r.chargeStatus === 'not_charged' ? t('sellerBillingPanel.notChargedNoInvoice', { amount: formatCurrency(r.subtotalMinor, r.currency) }) : `${formatCurrency(r.subtotalMinor, r.currency)} · ${r.chargeStatus}`}</span>
            </li>
          ))}</ul>}
      </div>
    </section>
  );
}
