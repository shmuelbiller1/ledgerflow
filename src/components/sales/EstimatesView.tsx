import { LinkedRecordBoundary } from '../common/LinkedRecordPage';
import { amountStep } from '../../lib/currencyMinorUnits';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { workspaceActor } from '../../lib/guestActor';
import { RecordInlineField } from '../ui/RecordInlineField';
import { EstimateSignLink, EstimateSignedNote } from './EstimateSignLink';
import { dueMilestones } from '../../lib/milestones';
import React, { useState } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useGuardedClose } from '../../hooks/useUnsavedChangesGuard';
import { useFormDraft } from '../../hooks/useFormDraft';
import { useNewRecord } from '../../hooks/useNewRecord';
import { keptWith } from '../../lib/formDrafts';
import { formatCurrency, formatDate, getLocalDateISO, readAmountCents } from '../../lib/utils';
import { isDefinitiveCommandRefusal } from '../../lib/commandTransport';
import { Plus, ArrowRight, FileText, Eye, Download, Paperclip } from 'lucide-react';
import { nextDocumentNumber } from '../../services/documentNumbers';
import { toast } from 'sonner';
import PdfPreviewModal from '../ui/PdfPreviewModal';
import { downloadDocumentPdf } from '../../services/documentDownloads';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { LoadingState } from '../ui/LoadingState';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { EmptyState } from '../ui/EmptyState';
import { Labelled } from '../ui/Labelled';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { convertEstimateToInvoice } from '../../lib/estimateConverter';
import { estimateDeposits } from '../../lib/advancePayments';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import AttachmentsPanel from '../common/AttachmentsPanel';
import EstimateDepositDialog from './EstimateDepositDialog';
import OrderInvoiceDialog from './OrderInvoiceDialog';
import OrderDeliveryDialog from './OrderDeliveryDialog';
import { goodsLeaveWith } from '../../lib/deliveries';
import { EstimateLinesEditor } from './EstimateLinesEditor';
import { blankEstimateLine, estimateLinesProblem, type EstimateLineDraft, toEstimateLines } from '../../lib/estimateLines';
import { type OrderPart, type OrderStage, hasItemLines, isOrder, orderPartInvoice, orderProgress, orderStage, partCents, partLabel, resolvePart, orderPartSelectionKey } from '../../lib/salesOrders';
import type { Estimate } from '../../types';
import { saveEstimate, setEstimateStatus } from '../../lib/recordWrites';
import { useBookCurrency } from '../../hooks/useBookCurrency';

type EstimateRow = Estimate & { currency?: string; description?: string };
type PendingPartAttempt = {
  selection: OrderPart;
  selectionKey: string;
  cents: number;
  operationId: string;
  invoice: Record<string, unknown>;
  progress: ReturnType<typeof orderProgress>;
  preparedAttempt?: { invoice: Record<string, unknown>; postingDay: string };
};

// Keep uncertain retries outside the view component: Sales unmounts this screen when another tab opens.
const pendingPartAttempts = new Map<string, PendingPartAttempt>();
const FILTERS: Array<{ id: 'all' | 'quotes' | 'orders' | 'done'; label: string; stages: OrderStage[] | null }> = [
  { id: 'all', label: 'All', stages: null },
  { id: 'quotes', label: 'Quotes', stages: ['quote'] },
  { id: 'orders', label: 'Orders to invoice', stages: ['order', 'partly invoiced'] },
  { id: 'done', label: 'Invoiced or closed', stages: ['invoiced', 'declined', 'expired'] },
];
const STAGE_STYLE: Record<OrderStage, string> = {
  quote: 'bg-[var(--warn)]/10 text-[var(--warn)] dark:text-[var(--warn)]',
  order: 'bg-[var(--brass)]/10 text-[var(--brass-text)] dark:text-[var(--brass-text)]',
  'partly invoiced': 'bg-[var(--brass)]/10 text-[var(--brass-text)] dark:text-[var(--brass-text)]',
  invoiced: 'bg-[var(--pos)]/10 text-[var(--pos)]',
  declined: 'bg-[var(--muted)]/10 text-[var(--muted)]',
  expired: 'bg-[var(--muted)]/10 text-[var(--muted)]' };

function EstimatesView() {
  const user = useAuthStore(workspaceActor);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  // #1333 P0.2: "Open invoice" and the invoiced numbers on an order open the draft the conversion
  // made, through the same record link every other screen uses (hash #sales/invoice/<id>).
  const openRecord = useUIStore(s => s.openRecord);
  const [filesFor, setFilesFor] = useState<{ workspaceId: string; key: string } | null>(null);
  const filesWorkspaceId = currentWorkspaceId || '';
  const filesOpen = (key: string) => filesFor?.workspaceId === filesWorkspaceId && filesFor.key === key;
  const toggleFiles = (key: string) => setFilesFor(current =>
    current?.workspaceId === filesWorkspaceId && current.key === key ? null : { workspaceId: filesWorkspaceId, key },
  );
  // quotes are in the workspace's currency (they were all saved as USD)
  const workspaceCurrency = useBookCurrency();
  const { convertEstimate } = useEntityOperations();

  const estimates = useLedgerStore(s => s.estimates);
  const customers = useLedgerStore(s => s.customers);
  const payments = useLedgerStore(s => s.payments);
  const invoices = useLedgerStore(s => s.invoices);
  const { loading } = useLedgerCollections('customers', 'estimates');
  // only the "Deposit received" line and the orders' progress need payments and invoices: the list doesn't wait for them
  useLedgerCollections('payments', 'invoices');
  const dataHealth = useScreenDataHealth(['customers', 'estimates']);
  const role = useCurrentRole();
  const isGuest = useAuthStore(s => s.isGuest);
  const canTakeDeposit = role === 'owner' || role === 'accountant' || role === 'bookkeeper';
  const canWrite = canTakeDeposit;
  const [depositFor, setDepositFor] = useState<import("../../types").Estimate | null>(null);
  const [invoicing, setInvoicing] = useState<EstimateRow | null>(null);
  const [pendingParts, setPendingParts] = useState<Record<string, PendingPartAttempt>>(() => Object.fromEntries(pendingPartAttempts));
  const pendingPartKey = (estimateId: string) => `${currentWorkspaceId || ''}:${user?.uid || ''}:${estimateId}`;
  const rememberPendingPart = (key: string, attempt: PendingPartAttempt) => {
    pendingPartAttempts.set(key, attempt);
    setPendingParts(previous => ({ ...previous, [key]: attempt }));
  };
  const updatePendingPart = (key: string, operationId: string, preparedAttempt: PendingPartAttempt['preparedAttempt']) => {
    const current = pendingPartAttempts.get(key);
    if (!current || current.operationId !== operationId) return;
    const updated = { ...current, preparedAttempt };
    pendingPartAttempts.set(key, updated);
    setPendingParts(previous => previous[key]?.operationId === operationId ? { ...previous, [key]: updated } : previous);
  };
  const forgetPendingPart = (key: string, operationId: string) => {
    if (pendingPartAttempts.get(key)?.operationId === operationId) pendingPartAttempts.delete(key);
    setPendingParts(previous => {
      if (previous[key]?.operationId !== operationId) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
  };
  // BF-08 step 2: where stock leaves with deliveries, orders of stock items are delivered apart from invoicing
  const deliveriesShip = useAuthStore(s => goodsLeaveWith(s.getCurrentWorkspace()) === 'delivery');
  const [delivering, setDelivering] = useState<EstimateRow | null>(null);
  const [ordering, setOrdering] = useState<string | null>(null);
  const [customerReference, setCustomerReference] = useState('');
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['id']>('all');
  const rows = (estimates as EstimateRow[]).map(est => {
    const progress = orderProgress(est, invoices || []);
    return { est, progress, stage: orderStage(est, progress) };
  });
  const shownRows = rows.filter(r => !FILTERS.find(f => f.id === filter)?.stages || FILTERS.find(f => f.id === filter)!.stages!.includes(r.stage));

  const [isCreating, setIsCreating] = useState(false);
  const [customerId, setCustomerId] = useState('');
  const [description, setDescription] = useState('');
  const [amountDollars, setAmountDollars] = useState('');
  // BF-08: a quote can have lines (items, quantities, prices) instead of one amount
  const [lines, setLines] = useState<EstimateLineDraft[]>([]);
  const [expiryDate, setExpiryDate] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [previewEstimate, setPreviewEstimate] = useState<import("../../types").Estimate | null>(null);
  const estimateDirty = Boolean(customerId || description.trim() || amountDollars.trim() || expiryDate || lines.length > 0);
  const resetCreateEstimate = () => {
    setIsCreating(false);
    setCustomerId('');
    setDescription('');
    setAmountDollars('');
    setExpiryDate('');
    setLines([]);
  };
  // EASY-6: a half-written estimate is still there after going to another page
  const draftValue = { customerId, customerName: customers.find(c => c.id === customerId)?.name || '', description, amountDollars, lines, expiryDate, currency: workspaceCurrency };
  const draft = useFormDraft({
    form: 'estimate', workspaceId: currentWorkspaceId, open: isCreating, dirty: estimateDirty, value: draftValue,
    restore: kept => { setCustomerId(kept.customerId); setDescription(kept.description); setAmountDollars(kept.amountDollars); setLines(kept.lines); setExpiryDate(kept.expiryDate); },
    // the amounts were typed in that currency, so a draft in another one cannot be taken back
    valid: (v: unknown): v is typeof draftValue => keptWith(v, ['customerId', 'description', 'amountDollars', 'expiryDate'], 'lines') && v.currency === workspaceCurrency,
  });
  useNewRecord('estimate', canWrite, () => setIsCreating(true));
  const closeCreateEstimate = useGuardedClose(estimateDirty, 'estimate', () => { draft.clear(); resetCreateEstimate(); }, isCreating);

  const handleCreateEstimate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentWorkspaceId || !user) return;
    const linesProblem = lines.length > 0 ? estimateLinesProblem(lines, workspaceCurrency) : null;
    if (linesProblem) {
      toast.error(linesProblem);
      return;
    }
    // MU-01: the amount is typed in the workspace currency, so its own minor units
    const typedCents = readAmountCents(amountDollars, { currency: workspaceCurrency });
    if (lines.length === 0 && (typedCents === null || typedCents <= 0)) {
      toast.error('Please enter a valid amount');
      return;
    }
    if (!customerId) {
      toast.error('Please select a customer');
      return;
    }

    setIsSubmitting(true);
    try {
      const customerObj = customers.find(c => c.id === customerId);
      // the next number of the estimate series; never a random one, which could repeat (L-189)
      let allocatedEstNumber: string;
      try {
        allocatedEstNumber = await nextDocumentNumber(currentWorkspaceId, 'estimate');
      } catch (e) {
        toast.error('Not saved: no estimate number', { description: e instanceof Error ? e.message : String(e) });
        return;
      }

      const estData = {
        uid: user.uid,
        workspaceId: currentWorkspaceId,
        number: allocatedEstNumber,
        customerId,
        customerName: customerObj?.name || 'Customer',
        date: getLocalDateISO(),
        expiryDate: expiryDate || getLocalDateISO(),
        amountCents: lines.length > 0 ? lines.reduce((sum, l) => sum + l.amountCents, 0) : (typedCents ?? 0),
        ...(lines.length > 0 ? { lines: toEstimateLines(lines) } : {}),
        currency: workspaceCurrency,
        status: 'draft' as const,
        description: description || 'Quote / Estimate',
        createdAt: new Date().toISOString()
      };

      await saveEstimate(currentWorkspaceId, estData as unknown as Record<string, unknown>);
      toast.success('Estimate created successfully');
      draft.clear();
      resetCreateEstimate();
    } catch (err) {
      toast.error((err as Error).message || 'Failed to create estimate');
    } finally {
      setIsSubmitting(false);
    }
  };

  // L-163: the invoice goes through the posting path (useEntityOperations), as a draft to review
  // and send, with the estimate's lines; it was written straight to the database as "sent" with
  // no ledger posting (so no receivable or revenue), a dropped totalCents field and no lines.
  /** The next invoice number from the server; no made-up number (a random one could repeat an existing invoice's). */
  const nextInvoiceNumber = async (): Promise<string | undefined> => {
    try {
      return await nextDocumentNumber(currentWorkspaceId || '', 'invoice');
    } catch (e) {
      console.error('Failed to fetch next invoice number', e);
    }
    toast.error('Could not get the next invoice number. Please try again.');
    return undefined;
  };

  // #1333 P0.2/P0.4: one conversion at a time in this tab — a second click while the first is
  // still writing cannot start a second invoice. The server-side idempotency (estimate already
  // converted → same invoice back) is the authority; this is the visible half.
  const [convertingId, setConvertingId] = useState<string | null>(null);
  const handleConvertToInvoice = async (est: EstimateRow) => {
    if (!currentWorkspaceId || !user || est.status === 'converted' || convertingId) return;
    setConvertingId(est.id);

    try {
      const invoiceNumber = await nextInvoiceNumber();
      if (!invoiceNumber) return;

      // the draft invoice (src/lib/estimateConverter.ts, tested); convertEstimate stamps id, uid and workspace
      const { id: _id, uid: _uid, workspaceId: _workspaceId, ...draft } = convertEstimateToInvoice(est);
      // #1333 P0.4: ONE request — the server creates the invoice and marks the quote converted in one
      // transaction, and a repeat finds the invoice that exists instead of making a second one.
      const converted = await convertEstimate(est, {
        ...draft,
        number: invoiceNumber,
        // the estimate's own currency, else the books' currency this screen already read once
        // (workspaceCurrency: USD only for an old workspace with none set) — never a bare 'USD'
        currency: est.currency || workspaceCurrency,
        metadata: { convertedFromEstimateId: est.id, convertedFromEstimateNumber: est.number || est.id } });
      if (!converted.created) {
        toast.info(`This quote was already converted to invoice ${converted.invoiceNumber}.`);
        return;
      }

      const deposit = estimateDeposits(payments || [], est.id);
      toast.success(`Estimate converted to draft invoice ${invoiceNumber}. Open it from this row ("Open invoice") or from Sales → Invoices, then review and send it.${deposit.unappliedCents > 0 ? ` Its deposit of ${formatCurrency(deposit.unappliedCents, est.currency)} is applied with "Apply deposit" once it is sent.` : ''}`);
    } catch (err) {
      toast.error((err as Error).message || 'Failed to convert estimate');
    } finally {
      setConvertingId(null);
    }
  };

  // K-04: the customer said yes — the estimate becomes a sales order, invoiced in one go or in parts
  const confirmOrder = async (est: EstimateRow) => {
    if (!user) return;
    try {
      await setEstimateStatus(currentWorkspaceId || '', est.id, 'accepted', {
        ...(customerReference.trim() ? { customerReference: customerReference.trim().slice(0, 100) } : {}) });
      setOrdering(null);
      setCustomerReference('');
      toast.success(`Estimate ${est.number || ''} is now an order. "Invoice" bills it in one go or in parts.`);
    } catch (err) {
      toast.error((err as Error).message || 'The order could not be saved');
    }
  };

  const declineEstimate = async (est: EstimateRow) => {
    try {
      await setEstimateStatus(currentWorkspaceId || '', est.id, 'declined');
      toast.success(`Estimate ${est.number || ''} marked declined`);
    } catch (err) {
      toast.error((err as Error).message || 'Could not mark it declined');
    }
  };

  // Keep the exact attempt and selection while a response is uncertain, including when the dialog
  // closes/reopens or invoice subscriptions refresh. A different selection must not inherit its key.
  const invoiceOrderPart = async (est: EstimateRow, chosen: OrderPart) => {
    const pendingKey = pendingPartKey(est.id);
    let attempt: PendingPartAttempt | undefined;
    try {
      const selectionKey = orderPartSelectionKey(chosen);
      const retained = pendingParts[pendingKey];
      if (retained && retained.selectionKey !== selectionKey) {
        throw new Error('A previous invoice request may have succeeded. Retry its original selection before starting a different part.');
      }
      attempt = retained;
      if (!attempt) {
        const fresh = orderProgress(est, invoices || []);
        const freshPart = resolvePart(chosen, est, fresh);
        const freshCents = partCents(freshPart, fresh, est);
        const invoiceNumber = await nextInvoiceNumber();
        if (!invoiceNumber) return;
        attempt = {
          selection: chosen,
          selectionKey,
          cents: freshCents,
          progress: fresh,
          // stable across tabs at this same point; retries in this dialog keep the exact key and payload
          operationId: `estconv_${est.id}_p${freshCents}_i${fresh.invoicedCents}`,
          invoice: {
            ...orderPartInvoice(est, fresh, freshCents, partLabel(freshPart, est, fresh), freshPart),
            number: invoiceNumber,
            currency: est.currency || workspaceCurrency },
        };
        rememberPendingPart(pendingKey, attempt);
      }
      const { cents, progress } = attempt;
      // #1333 P0.4: the part invoice and the order's final stage (when this part finishes it) travel in
      // one request; the server re-reads what is left on the order, so a repeat cannot bill past it.
      const converted = await convertEstimate(est, attempt.invoice, {
        partCents: cents,
        operationId: attempt.operationId,
        preparedAttempt: attempt.preparedAttempt,
        onPrepared: preparedAttempt => updatePendingPart(pendingKey, attempt!.operationId, preparedAttempt),
      });
      forgetPendingPart(pendingKey, attempt.operationId);
      const finished = progress.invoicedCents + cents >= progress.totalCents;
      toast.success(`Draft invoice ${converted.invoiceNumber} for ${formatCurrency(cents, est.currency)} created${finished ? ': the order is fully invoiced' : `; ${formatCurrency(progress.leftCents - cents, est.currency)} left on the order`}. Review it in Sales, then send it.`);
    } catch (err) {
      if (attempt && isDefinitiveCommandRefusal(err)) {
        forgetPendingPart(pendingKey, attempt.operationId);
      }
      // The dialog closes only on success. Definitive refusals release their attempt so the person can
      // adjust against fresh progress; ambiguous outcomes keep the exact selection and payload locked.
      toast.error((err as Error).message || 'The part invoice could not be created');
      throw err;
    }
  };

  return (
    <div className="w-full min-w-0 p-6 space-y-6 max-w-7xl mx-auto">
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what="this screen" />
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-[var(--line)] pb-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="shrink-0 p-2.5 rounded-xl bg-[var(--brass)]/10 text-[var(--brass-text)] dark:text-[var(--brass-text)]">
            <FileText className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-[var(--text)]">Estimates & Quotes</h1>
            <p className="text-xs text-[var(--muted)] dark:text-[var(--faint)]">
              Create proposals, track client approvals, and convert quotes directly into invoices
            </p>
          </div>
        </div>

        <button
          onClick={() => setIsCreating(true)}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] rounded-lg transition-colors"
        >
          <Plus className="w-4 h-4" />
          New Estimate
        </button>
      </div>

      {/* New Estimate Modal / Form */}
      {isCreating && (
        <form onSubmit={handleCreateEstimate} className="p-6 bg-[var(--surface)] border border-[var(--line)] rounded-xl space-y-4">
          <h2 className="text-sm font-bold text-[var(--text)]">Create New Quote / Estimate</h2>
          {draft.banner}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <Labelled labelClassName="block text-xs font-semibold text-[var(--text)] mb-1" label="Customer *">
                <select
                  value={customerId}
                  onChange={e => setCustomerId(e.target.value)}
                  required
                  className="input-field w-full px-3 py-2 text-xs bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
                >
                  <option value="">Select Customer...</option>
                  {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </Labelled>
            </div>
            <div>
              {lines.length === 0 ? (
                <Labelled labelClassName="block text-xs font-semibold text-[var(--text)] mb-1" label={`Amount (${workspaceCurrency === 'USD' ? '$' : workspaceCurrency}) *`}>
                  <input
                    type="number"
                    step={amountStep(workspaceCurrency)}
                    min={amountStep(workspaceCurrency)}
                    placeholder="0.00"
                    value={amountDollars}
                    onChange={e => setAmountDollars(e.target.value)}
                    required
                    className="input-field w-full px-3 py-2 text-xs bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)] font-mono"
                  />
                </Labelled>
              ) : (
                <p className="text-xs"><span className="block font-semibold text-[var(--text)] mb-1">Amount</span>
                  <span className="font-mono font-bold">{formatCurrency(lines.reduce((sum, l) => sum + l.amountCents, 0), workspaceCurrency)}</span> from the lines</p>
              )}
            </div>
            <div>
              <Labelled labelClassName="block text-xs font-semibold text-[var(--text)] mb-1" label="Expiration Date">
                <input
                  type="date"
                  value={expiryDate}
                  onChange={e => setExpiryDate(e.target.value)}
                  className="input-field w-full px-3 py-2 text-xs bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
                />
              </Labelled>
            </div>
          </div>
          <div>
            <Labelled labelClassName="block text-xs font-semibold text-[var(--text)] mb-1" label="Description / Project Scope">
              <input
                type="text"
                placeholder="e.g. Website Design & Custom ERP Development"
                value={description}
                onChange={e => setDescription(e.target.value)}
                className="input-field w-full px-3 py-2 text-xs bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[var(--text)]"
              />
            </Labelled>
          </div>
          {lines.length > 0 ? (
            <EstimateLinesEditor lines={lines} onChange={setLines} currency={workspaceCurrency} customerId={customerId} />
          ) : (
            <button type="button" onClick={() => setLines([blankEstimateLine(description, amountDollars, workspaceCurrency)])}
              className="text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline">
              Add lines (items, quantities, prices)
            </button>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={closeCreateEstimate}
              className="px-3 py-1.5 text-xs text-[var(--muted)] hover:bg-[var(--elevated)] dark:hover:bg-[var(--surface)] rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-4 py-1.5 text-xs font-semibold bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] rounded-lg"
            >
              Save Estimate
            </button>
          </div>
        </form>
      )}

      {estimates.length > 0 && (
        <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
          {FILTERS.map(f => {
            const count = f.stages ? rows.filter(r => f.stages!.includes(r.stage)).length : rows.length;
            return (
              <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}
                className={`option-state min-h-11 px-3 py-1 text-xs font-semibold rounded-full border ${filter === f.id ? '' : 'border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]'}`}>
                {f.label} ({count})
              </button>
            );
          })}
        </div>
      )}

      {/* Estimates Table */}
      <div role="region" aria-label="Estimates table" tabIndex={0} className="border border-[var(--line)] rounded-xl overflow-x-auto bg-[var(--panel)] shadow-2xs">{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
        {loading ? <LoadingState what="estimates" /> : estimates.length === 0 ? (
          <EmptyState
            title="No estimates yet"
            description="An estimate quotes a price before the sale; once accepted it becomes the invoice without retyping."
            actionLabel={canWrite ? 'Add your first estimate' : undefined}
            onAction={canWrite ? () => setIsCreating(true) : undefined}
          />
        ) : (
          <TanStackDataGrid
caption={"Estimates"}
data={shownRows.map(({ est, progress, stage }) => { const attachmentKey = `estimates:${est.id}`;
                const label = `Estimate ${est.number || est.id}`;
return { est, progress, stage, attachmentKey, label }; })}
getRowId={({ attachmentKey }) => attachmentKey}
columnScope="estimates"
columnLabel={"Estimates"}
rowHeaderColumn="estimate"
hidePaginationOnSinglePage
enableGlobalFilter={false}
emptyState={<div className="p-4 text-center">Nothing here.</div>}
getRowProps={() => ({ className: "hover:bg-[var(--elevated)]/30" })}
renderDetail={({ est, attachmentKey, label }) => (filesOpen(attachmentKey) && (<AttachmentsPanel target={{ collection: 'estimates', id: est.id, label }} workspaceId={est.workspaceId} />))}
columns={[
{ id: 'estimate', header: "Estimate #", accessorFn: ({ est }) => est.number, cell: ({ row: { original: { est, label: _label } } }) => (<><RecordInlineField collection="estimates" record={est} field="number" label={`Reference of estimate ${est.number}`} display={`#${est.number}`} canEdit={est.status === 'draft'} /><div><RecordInlineField collection="estimates" record={est} field="notes" kind="textarea" label={`Notes of estimate ${est.number}`} canEdit={est.status === 'draft'} placeholder="Add notes" /></div></>) },
{ id: 'customer', header: "Customer", accessorFn: ({ est }) => est.customerName, cell: ({ row: { original: { est } } }) => (est.customerName) },
{ id: 'date', header: "Date", accessorFn: ({ est }) => est.date, cell: ({ row: { original: { est, label: _label } } }) => (<><RecordInlineField collection="estimates" record={est} field="date" kind="date" label={`Date of estimate ${est.number}`} canEdit={est.status === 'draft'} /><div>Expires: <RecordInlineField collection="estimates" record={est} field="expiryDate" kind="date" label={`Expiry of estimate ${est.number}`} canEdit={est.status === 'draft'} placeholder="Add expiry" /></div></>) },
{ id: 'status', header: "Status", accessorFn: ({ est }) => est.status, cell: ({ row: { original: { est, progress, stage } } }) => (<><span className={`px-2 py-0.5 rounded-full text-xs font-bold uppercase ${STAGE_STYLE[stage]}`}>
                      {stage}
                    </span>
                    {isOrder(est) && (
                      <div className="mt-1 text-xs text-[var(--muted)]">
                        {est.customerReference && <div>Customer ref {est.customerReference}</div>}
                        {progress.invoices.length > 0 && <div>Invoiced {formatCurrency(progress.invoicedCents, est.currency)} ({progress.invoices.map((inv, i) => (
                          <React.Fragment key={inv.id}>{i > 0 && ', '}<button type="button" onClick={() => openRecord({ type: 'invoice', id: inv.id })}
                            className="underline decoration-dotted underline-offset-2 hover:text-[var(--brass-text)]"
                            title={`Open invoice ${inv.number || inv.id}`}>{inv.number || inv.id}</button></React.Fragment>
                        ))})</div>}
                        {progress.leftCents > 0 && <div className="font-semibold text-[var(--text)]">{formatCurrency(progress.leftCents, est.currency)} left to invoice</div>}
                      </div>
                    )}</>) },
{ id: 'amount', header: "Amount", accessorFn: ({ est }) => est.amountCents, cell: ({ row: { original: { est } } }) => (<div className="text-end tabular-nums">{<>{formatCurrency(est.amountCents, est.currency)}
                    {(() => {
                      const deposit = estimateDeposits(payments || [], est.id);
                      return deposit.receivedCents > 0 ? (
                        <div className="text-xs font-semibold text-[var(--pos)]">
                          Deposit received {formatCurrency(deposit.receivedCents, est.currency)}{deposit.unappliedCents > 0 && est.status === 'converted' ? ' · apply it on the invoice' : ''}
                        </div>
                      ) : null;
                    })()}</>}</div>) },
{ id: 'actions', header: "Actions", enableSorting: false, cell: ({ row: { original: { est, progress, stage, attachmentKey, label: _label } } }) => (<div className="text-end tabular-nums">{<><div className="flex items-center justify-end gap-1.5">
                      <button type="button" aria-expanded={filesOpen(attachmentKey)} aria-label={`Manage files for estimate ${est.number || est.id}`}
                        onClick={() => toggleFiles(attachmentKey)} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-[var(--muted)] hover:text-[var(--brass-text)] focus-visible:outline focus-visible:outline-2" title="Files">
                        <Paperclip className="w-4 h-4" aria-hidden="true" />
                      </button>
                      <button type="button" onClick={() => setPreviewEstimate(est)} aria-label={`Preview PDF for estimate ${est.number || est.id}`}
                        className="inline-flex min-h-11 items-center justify-center gap-1 px-2 text-[var(--muted)] hover:text-[var(--brass-text)] hover:bg-[var(--elevated)] rounded-md transition-colors" title="Preview PDF">
                        <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                        {/* WCAG AA: slate-500 on the dark row's panel is 3.36:1; slate-300 reaches
                            ~10:1 and keeps the label readable in both themes. */}
                        <span className="text-xs font-semibold dark:text-[var(--faint)]">Preview</span>
                      </button>
                      <button type="button" onClick={() => downloadDocumentPdf('estimate', est.id, currentWorkspaceId || 'default', `estimate_${est.number || est.id}.pdf`)} aria-label={`Download PDF for estimate ${est.number || est.id}`}
                        className="inline-flex min-h-11 min-w-11 items-center justify-center text-[var(--muted)] hover:text-[var(--brass-text)] hover:bg-[var(--elevated)] rounded-md transition-colors" title="Download PDF">
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                      {canTakeDeposit && !['converted', 'declined', 'expired'].includes(est.status) && (
                        <button type="button" disabled={isGuest} title={isGuest ? 'Deposits need a signed-in workspace.' : undefined} onClick={() => { if (!isGuest) setDepositFor(est); }}
                          className="px-2.5 py-1 text-xs font-semibold border border-[var(--line)] text-[var(--text)] rounded-md hover:bg-[var(--elevated)]"
                          aria-label={`Take a deposit for estimate ${est.number || ''}`.trim()}>
                          Deposit
                        </button>
                      )}
                      {canWrite && stage === 'quote' && (
                        <>
                          <button type="button" onClick={() => { setOrdering(est.id); setCustomerReference(''); }}
                            className="px-2.5 py-1 text-xs font-semibold border border-[var(--brass)]/40 text-[var(--brass-text)] dark:text-[var(--brass-text)] rounded-md hover:bg-[var(--brass)]/10"
                            aria-label={`Make estimate ${est.number || est.id} an order`} title="The customer said yes: invoice it in one go or in parts">
                            Order
                          </button>
                          {currentWorkspaceId && !isGuest && <EstimateSignLink workspaceId={currentWorkspaceId} estimate={est} />}
                          <button type="button" onClick={() => void declineEstimate(est)}
                            className="px-2.5 py-1 text-xs text-[var(--muted)] hover:text-[var(--text)] hover:underline"
                            aria-label={`Mark estimate ${est.number || est.id} declined`}>
                            Declined
                          </button>
                        </>
                      )}
                      {deliveriesShip && isOrder(est) && hasItemLines(est) && stage !== 'declined' && (
                        <button type="button" onClick={() => setDelivering(est)}
                          className="px-2.5 py-1 text-xs font-semibold border border-[var(--brass)]/40 text-[var(--brass-text)] dark:text-[var(--brass-text)] rounded-md hover:bg-[var(--brass)]/10 ms-1"
                          aria-label={`Deliver order ${est.number || ''}`.trim()} title="Goods leaving: stock goes down and their cost is booked">
                          Deliver
                        </button>
                      )}
                      {canWrite && isOrder(est) && progress.leftCents > 0 && stage !== 'declined' && (
                        <button type="button" onClick={() => setInvoicing(est)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] rounded-md transition-colors ms-1"
                          aria-label={`Invoice order ${est.number || ''}`.trim()}>
                          <span>Invoice</span>
                          <ArrowRight className="w-3 h-3 rtl:rotate-180" aria-hidden="true" />
                        </button>
                      )}
                      {est.status !== 'converted' && !isOrder(est) && stage !== 'declined' && (
                        <button type="button" onClick={() => void handleConvertToInvoice(est)} disabled={convertingId !== null}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] rounded-md transition-colors ms-1 disabled:opacity-60 disabled:cursor-not-allowed"
                          title="Create a draft invoice from this estimate — nothing is sent or posted until you review it">
                          <span>{convertingId === est.id ? 'Converting…' : 'Convert to invoice'}</span>
                          <ArrowRight className="w-3 h-3 rtl:rotate-180" aria-hidden="true" />
                        </button>
                      )}
                      {est.status === 'converted' && est.convertedInvoiceId && (
                        <button type="button" onClick={() => openRecord({ type: 'invoice', id: est.convertedInvoiceId! })}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold border border-[var(--pos)]/30/40 text-[var(--pos)] rounded-md hover:bg-[var(--pos)]/10 ms-1"
                          aria-label={`Open the draft invoice for estimate ${est.number || est.id}`}
                          title="The draft invoice this estimate became: open it to review, edit and send">
                          <FileText className="w-3 h-3" aria-hidden="true" />
                          <span>Open invoice</span>
                        </button>
                      )}
                    </div>
                    <EstimateSignedNote signature={est.signature} />
                    {dueMilestones(est.milestones, getLocalDateISO()).slice(0, 1).map(m => <p key={m.id} className="mt-1 text-right text-xs font-semibold text-[var(--warn)] dark:text-[var(--warn)]">Milestone due: <bdi>{m.label}</bdi> ({m.percent}%), {formatDate(m.due!)}</p>)}
                    {ordering === est.id && (
                      <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
                        <label className="flex items-center gap-1 text-[var(--muted)]">Customer&apos;s reference
                          <input value={customerReference} onChange={e => setCustomerReference(e.target.value)} placeholder="Their PO number (optional)"
                            className="input-field px-2 py-1 border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]" />
                        </label>
                        <button type="button" onClick={() => void confirmOrder(est)} className="px-2.5 py-1 rounded-md bg-[var(--brass)] hover:bg-[var(--brass-hover)] text-[var(--on-brass)] font-semibold">Make it an order</button>
                        <button type="button" onClick={() => setOrdering(null)} className="text-[var(--muted)] hover:underline">Cancel</button>
                      </div>
                    )}</>}</div>) }
]}
/>
        )}
      </div>

      {depositFor && <EstimateDepositDialog estimate={depositFor} onClose={() => setDepositFor(null)} />}
      {delivering && <OrderDeliveryDialog order={delivering} canWrite={canWrite} onClose={() => setDelivering(null)} />}
      {invoicing && (
        <OrderInvoiceDialog estimate={invoicing} progress={orderProgress(invoicing, invoices || [])} currency={invoicing.currency || workspaceCurrency}
          pendingAttempt={pendingParts[pendingPartKey(invoicing.id)]} onCreate={part => invoiceOrderPart(invoicing, part)} onClose={() => setInvoicing(null)} canWrite={canWrite} />
      )}
      {previewEstimate && (
        <PdfPreviewModal
          isOpen={!!previewEstimate}
          onClose={() => setPreviewEstimate(null)}
          title={`Estimate ${previewEstimate.number || previewEstimate.id}`}
          documentType="estimate"
          documentId={previewEstimate.id}
          workspaceId={currentWorkspaceId || 'default'}
          filename={`estimate_${previewEstimate.number || previewEstimate.id}.pdf`}
        />
      )}
    </div>
  );
}

export default function EstimatesViewScreen() {
  return <LinkedRecordBoundary types={['estimate']}><EstimatesView /></LinkedRecordBoundary>;
}
