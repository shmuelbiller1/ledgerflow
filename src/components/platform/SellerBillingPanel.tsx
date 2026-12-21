/**
 * #1319 seller billing panel.
 *
 * Shows the seller's provisioned Path A client books and metering snapshots, lets the seller enter
 * their OWN rate plan, preview usage and save an unsaved snapshot. It never chooses a price, saves
 * or sends an invoice, or charges money. Preview is read-only; a saved snapshot stays a metering
 * record with invoiceId null and chargeStatus 'not_charged'.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Receipt, Users, RefreshCw } from 'lucide-react';
import { runCommand } from '../../lib/runCommand';
import { BRAND } from '../../config/brand';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import { readAmountCents } from '../../lib/moneyFormat';
import { useAuthStore } from '../../stores/useAuthStore';
import type { WorkspaceGroup } from '../../lib/workspaceGroups';
import { RowTable } from '../ui/RowTable';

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
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const [clients, setClients] = useState<SellerClient[]>([]);
  const [runs, setRuns] = useState<SellerRun[]>([]);
  const [groups, setGroups] = useState<WorkspaceGroup[]>([]);
  const [busy, setBusy] = useState(false);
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
    if (!workspaceId) return;
    setBusy(true); setError('');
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
    } finally { setBusy(false); }
  }, [workspaceId]);
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => { if (live) void load(); });
    return () => { live = false; };
  }, [load]);

  const parsedPlan = useMemo(() => {
    const ccy = currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(ccy)) return { problem: 'Choose a three-letter currency' } as const;
    const bookText = perBook.trim();
    const seatText = perSeat.trim();
    const bookMinor = bookText ? readAmountCents(bookText, { currency: ccy }) : undefined;
    const seatMinor = seatText ? readAmountCents(seatText, { currency: ccy }) : undefined;
    if (bookText && bookMinor === null) return { problem: 'Type the per-book fee as an amount' } as const;
    if (seatText && seatMinor === null) return { problem: 'Type the per-seat fee as an amount' } as const;
    if ((bookMinor ?? 0) <= 0 && (seatMinor ?? 0) <= 0) return { problem: 'Enter your own per-book or per-seat fee (at least one above zero)' } as const;
    const included = Number(includedSeats);
    if (!Number.isInteger(included) || included < 0) return { problem: 'Included seats must be a whole number of 0 or more' } as const;
    const tax = Number(taxPercent);
    if (!Number.isFinite(tax) || tax < 0 || tax > 100) return { problem: 'Tax % must be between 0 and 100' } as const;
    return {
      plan: {
        currency: ccy,
        ...(bookMinor ? { perBookMinor: bookMinor } : {}),
        ...(seatMinor ? { perSeatMinor: seatMinor } : {}),
        includedSeatsPerBook: included,
        taxPercent: tax,
      },
    } as const;
  }, [currency, perBook, perSeat, includedSeats, taxPercent]);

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
    if (!input) { setError(('problem' in parsedPlan && parsedPlan.problem) || 'Check the plan'); return; }
    setBusy(true); setError('');
    try {
      const data = await runCommand<{ data?: Preview }>({ path: '/api/v1/commands/seller.meteringpreview', method: 'POST', body: { workspaceId, input } });
      setPreview(data.data || null);
    } catch (err) { setPreview(null); setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };

  const savePlan = async (): Promise<boolean> => {
    const input = inputBase();
    if (!input) { setError(('problem' in parsedPlan && parsedPlan.problem) || 'Check the plan'); return false; }
    setBusy(true); setError('');
    try {
      await runCommand({ path: '/api/v1/commands/seller.saveplan', method: 'POST', body: { workspaceId, input: { plan: input.plan, autoRun, ...(groupId ? { groupId } : {}), ...(customerId.trim() ? { customerId: customerId.trim() } : {}), ...(customerName.trim() ? { customerName: customerName.trim() } : {}) } } });
      toast.success('Your rate plan was saved. No charge was made.');
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); return false; } finally { setBusy(false); }
  };

  const saveSnapshot = async (): Promise<boolean> => {
    const input = inputBase();
    if (!input) { setError(('problem' in parsedPlan && parsedPlan.problem) || 'Check the plan'); return false; }
    if (!/^\d{4}-\d{2}$/.test(period)) { setError('Period must be YYYY-MM'); return false; }
    if (!customerId.trim()) { setError('Enter the customer id this draft is prepared for'); return false; }
    setBusy(true); setError('');
    try {
      await runCommand({
        path: '/api/v1/commands/seller.meteringrun', method: 'POST',
        body: { workspaceId, input: { ...input, customerId: customerId.trim(), period } },
        headers: { 'Idempotency-Key': `seller-run-${workspaceId}-${period}` },
      });
      toast.success('Metering snapshot saved. It is a draft record, not an invoice or a charge.');
      await load();
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); return false; } finally { setBusy(false); }
  };

  const provisionClient = async () => {
    const name = newName.trim();
    if (name.length < 2) { setError('Client book name needs at least 2 characters'); return; }
    if (!/^[A-Za-z]{3}$/.test(newCurrency.trim())) { setError('Currency must be three letters'); return; }
    setBusy(true); setError('');
    try {
      await runCommand({
        path: '/api/v1/commands/seller.provisionclient', method: 'POST',
        body: { workspaceId, input: { name, currency: newCurrency.trim().toUpperCase(), ...(groupId ? { groupId } : {}) } },
        headers: { 'Idempotency-Key': `seller-provision-${workspaceId}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${newCurrency.toUpperCase()}` },
      });
      setNewName('');
      toast.success('Client book created. No plan, price or charge was set.');
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };

  return (
    <section aria-labelledby="seller-billing-title" className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 id="seller-billing-title" className="text-base font-bold flex items-center gap-2 text-[var(--text)]">
            <Receipt aria-hidden="true" size={17} className="text-[var(--brass-text)]" /> Seller billing (Path A)
          </h3>
          <p className="text-sm text-[var(--muted)]">
            Meter your own client books with your own rates. {BRAND.name} does not choose prices, save invoices or charge here.
          </p>
        </div>
        <button type="button" onClick={() => void load()} disabled={busy} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--line)] px-3 text-sm font-semibold disabled:opacity-50">
          <RefreshCw aria-hidden="true" size={15} /> Refresh
        </button>
      </header>

      {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}

      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3">
        <h4 className="font-semibold flex items-center gap-2 text-[var(--text)]"><Users aria-hidden="true" size={15} /> Client books ({clients.length})</h4>
        {clients.length === 0
          ? <p className="text-sm text-[var(--muted)]">No provisioned client books yet. Use your workspace-scoped API key (write:workspaces) or the form below.</p>
          : <ul className="text-sm divide-y divide-[var(--line)]">{clients.map(c => <li key={c.id} className="py-1 flex justify-between gap-2"><span>{c.name}</span><span className="font-mono text-[var(--muted)]">{c.currency} · {c.id}</span></li>)}</ul>}
        <div className="grid gap-2 sm:grid-cols-3">
          <label className="text-sm space-y-1"><span className="block font-medium">New client book</span><input aria-label="New client book name" value={newName} onChange={e => setNewName(e.target.value)} className={`input-field ${field}`} /></label>
          <label className="text-sm space-y-1"><span className="block font-medium">Currency</span><input aria-label="New client currency" value={newCurrency} maxLength={3} onChange={e => setNewCurrency(e.target.value.toUpperCase())} className={`input-field ${field}`} /></label>
          <div className="flex items-end"><button type="button" onClick={() => void provisionClient()} disabled={busy} className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold disabled:opacity-50">Provision client book</button></div>
        </div>
        <p className="text-xs text-[var(--muted)]">You remain the owner. No plan, subscription, price, client user or charge is created.</p>
      </div>

      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3">
        <h4 className="font-semibold text-[var(--text)]">Your rate plan (caller-supplied; no {BRAND.name} price)</h4>
        <div className="grid gap-3 sm:grid-cols-4">
          <label className="text-sm space-y-1"><span className="block font-medium">Currency</span><input aria-label="Seller plan currency" value={currency} maxLength={3} onChange={e => setCurrency(e.target.value.toUpperCase())} className={`input-field ${field}`} /></label>
          <label className="text-sm space-y-1"><span className="block font-medium">Per book</span><input aria-label="Per book fee" inputMode="decimal" value={perBook} onChange={e => setPerBook(e.target.value)} placeholder="0.00" className={`input-field ${field}`} /></label>
          <label className="text-sm space-y-1"><span className="block font-medium">Per seat</span><input aria-label="Per seat fee" inputMode="decimal" value={perSeat} onChange={e => setPerSeat(e.target.value)} placeholder="0.00" className={`input-field ${field}`} /></label>
          <label className="text-sm space-y-1"><span className="block font-medium">Included seats per book</span><input aria-label="Included seats per book" inputMode="numeric" value={includedSeats} onChange={e => setIncludedSeats(e.target.value)} className={`input-field ${field}`} /></label>
          <label className="text-sm space-y-1"><span className="block font-medium">Tax %</span><input aria-label="Seller tax percent" inputMode="decimal" value={taxPercent} onChange={e => setTaxPercent(e.target.value)} className={`input-field ${field}`} /></label>
          <label className="text-sm space-y-1"><span className="block font-medium">Group scope (optional)</span>
            <select aria-label="Seller group scope" value={groupId} onChange={e => setGroupId(e.target.value)} className={`input-field ${field}`}>
              <option value="">All clients provisioned by this workspace</option>
              {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </label>
          <label className="text-sm space-y-1"><span className="block font-medium">Period</span><input aria-label="Metering period" value={period} maxLength={7} placeholder="YYYY-MM" onChange={e => setPeriod(e.target.value)} className={`input-field ${field}`} /></label>
          <label className="text-sm space-y-1"><span className="block font-medium">Customer id (for snapshot)</span><input aria-label="Customer id" value={customerId} onChange={e => setCustomerId(e.target.value)} className={`input-field ${field}`} /></label>
          <label className="text-sm space-y-1"><span className="block font-medium">Customer name (optional)</span><input aria-label="Customer name" value={customerName} onChange={e => setCustomerName(e.target.value)} className={`input-field ${field}`} /></label>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={autoRun} onChange={e => setAutoRun(e.target.checked)} /> Daily job saves a metering snapshot for the previous month</label>
        {'problem' in parsedPlan && <p className="text-xs text-[var(--muted)]">{parsedPlan.problem}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void doPreview()} disabled={busy || !('plan' in parsedPlan)} className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold disabled:opacity-50">Preview usage and draft</button>
          <button type="button" onClick={() => void savePlan()} disabled={busy || !('plan' in parsedPlan)} className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-sm font-semibold disabled:opacity-50">Save my rate plan</button>
          <button type="button" onClick={() => void saveSnapshot()} disabled={busy || !('plan' in parsedPlan)} className="min-h-11 rounded-xl bg-[var(--text)] px-4 text-sm font-semibold text-[var(--surface)] disabled:opacity-50">Save metering snapshot</button>
        </div>
      </div>

      {preview && (
        <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2 text-sm">
          <h4 className="font-semibold text-[var(--text)]">Preview — not saved, not sent, not charged</h4>
          <p className="text-[var(--muted)]">
            {preview.usage.independentBooks} independent book(s) · {preview.usage.billableSeats} billable seat(s) · {preview.usage.chargeableSeats} chargeable · Path B world values {preview.usage.worldValues} (not billed)
          </p>
          <RowTable
            caption="Preview charge lines"
            rows={preview.lines}
            rowKey={l => `${l.description}-${l.quantity}-${l.amountMinor}`}
            tableClassName="w-full text-sm"
            headRowClassName="sr-only"
            rowClassName="border-t border-[var(--line)]"
            columns={[
              { header: 'Description', headClassName: 'sr-only', className: 'py-1', cell: l => l.description },
              { header: 'Quantity and rate', align: 'right', headClassName: 'sr-only', className: 'py-1 font-mono tabular-nums', cell: l => <>{l.quantity} × {formatCurrency(l.rateMinor, preview.currency)}</> },
              { header: 'Amount', align: 'right', headClassName: 'sr-only', className: 'py-1 font-mono tabular-nums', cell: l => formatCurrency(l.amountMinor, preview.currency) },
            ]}
            footer={<>
              <tr className="border-t border-[var(--line)] font-semibold">
                <td className="py-1" colSpan={2}>Subtotal</td>
                <td className="py-1 text-end font-mono tabular-nums">{formatCurrency(preview.subtotalMinor, preview.currency)}</td>
              </tr>
              {typeof preview.draft.amountCents === 'number' && (
                <tr><td className="py-1" colSpan={2}>Draft total with tax (unsaved)</td><td className="py-1 text-end font-mono tabular-nums">{formatCurrency(preview.draft.amountCents, preview.currency)}</td></tr>
              )}
            </>}
          />
        </div>
      )}

      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2">
        <h4 className="font-semibold text-[var(--text)]">Saved metering snapshots ({runs.length})</h4>
        {runs.length === 0
          ? <p className="text-sm text-[var(--muted)]">No metering snapshots yet.</p>
          : <ul className="text-sm divide-y divide-[var(--line)]">{runs.map(r => (
            <li key={r.id} className="py-1 flex flex-wrap justify-between gap-2">
              <span>{r.period} · {r.workspaceIds.length} book(s)</span>
              <span className="font-mono tabular-nums">{formatCurrency(r.subtotalMinor, r.currency)} · {r.chargeStatus === 'not_charged' ? 'not charged · no invoice' : r.chargeStatus}</span>
            </li>
          ))}</ul>}
      </div>
    </section>
  );
}
