import { LinkedRecordBoundary } from '../common/LinkedRecordPage';
import { listsWords } from '../../locales/both/lists';
import { RowTable } from '../ui/RowTable';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { useDialog } from '../../hooks/useDialog';
import { useKeptState } from '../../hooks/useKeptState';
import { useGuardedClose } from '../../hooks/useUnsavedChangesGuard';
import { useFormDraft } from '../../hooks/useFormDraft';
import { useNewRecord } from '../../hooks/useNewRecord';
import { keptWith } from '../../lib/formDrafts';
import { PageHeader } from '../ui/PageHeader';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import React, { useId, useMemo, useState } from 'react';
import { ShoppingCart, Plus, ShieldCheck, X, Check, CheckCircle2, FileText, Ban, Printer, Trash2, Copy, AlertTriangle, RotateCw } from 'lucide-react';
import { DisclosureChevron } from '../ui/ExpandableSection';
import InlineEdit from '../ui/InlineEdit';
import PdfPreviewModal from '../ui/PdfPreviewModal';
import type { Bill, GoodsReceipt, PurchaseOrder, PurchaseOrderItem, Vendor } from '../../types';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCollection } from '../../hooks/useCollection';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { performThreeWayMatch } from '../../lib/threeWayMatchEngine';
import { lotExpiryProblem, lotProblem, normalizeLot, parseSerialList, serialListProblem } from '../../lib/serialNumbers';
import { awaitingApproval, billLinesFromOrder, canChangeOrder, canDeleteOrder, canMoveDelivery, lastOrderLines, nextPoNumber, orderDecision, orderDecisionProblem, poOrderNeedsApproval, vendorsByOrders } from '../../lib/purchaseOrders';
import { normalizePoApproval } from '../../lib/invoiceApproval';
import { pastLines, rankItems, rankLineTexts, todayKey } from '../../lib/suggestionRanking';
import { isArchivedParty } from '../../lib/contacts';
import { formatCurrency, formatDate, formatDecimal, formatTzDate, readAmountCents } from '../../lib/utils';
import { typedMinorUnits } from '../../lib/typedMinorUnits';
import { toast } from 'sonner';
import { amountStep, openBooksCurrency } from '../../lib/currencyMinorUnits';
import BillModal from './BillModal';
import AttachmentsPanel from '../common/AttachmentsPanel';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { inBackground } from '../../lib/inBackground';
import { changeWithUndo } from '../../lib/undoableChange';
import PurchaseOrderLines from './PurchaseOrderLines';
import { useGoodsReceived } from '../../areas/purchases/ui/useGoodsReceived';
import { purchases } from '../../locales/areas/purchases';
import { useArea } from '../../locales/useArea';
import { stateWord } from '../../lib/stateWord';

/**
 * Purchase orders (saved in `purchaseOrders`), goods received against them, and turning an order
 * into a bill (BE-11): the bill form opens filled with the vendor and the received (or ordered)
 * lines; the bill is posted like any other bill, and the order is marked billed. The 3-way match
 * compares order, receipts and bill. Before, orders and receipts lived only in the open page.
 */

type Tab = 'pos' | 'match' | 'receipts';
interface DraftLine { key: string; desc: string; qty: string; unitPrice: string; itemId: string }

const newLine = (): DraftLine => ({ key: crypto.randomUUID(), desc: '', qty: '1', unitPrice: '', itemId: '' });
const inputClass = 'w-full p-2 bg-[var(--panel)] border border-[var(--line)] rounded-lg text-[var(--text)]';

export const PurchaseOrdersView: React.FC = () => {
  const t = useArea(purchases);
  const listText = useArea(listsWords);
  const bills = useLedgerStore(s => (s.bills || []) as Bill[]);
  const vendors = useLedgerStore(s => (s.vendors || []) as Vendor[]);
  const accounts = useLedgerStore(s => s.accounts || []);
  // the vendors and stock this screen reads load on demand, so their loading state is shown (I-05)
  const { loading } = useLedgerCollections('bills', 'inventory', 'vendors');
  const dataHealth = useScreenDataHealth(['bills', 'inventory', 'vendors']);
  // a failed collection is explained by the notice above and must not keep the order table on a skeleton
  const collectionsLoading = loading && dataHealth.failedKeys.length === 0;
  // J-08: an order line can be a stock item; the bill made from the order brings its units in
  const stockItems = (useLedgerStore(s => s.inventory) || []).filter(i => i.itemType !== 'service');
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const role = useCurrentRole();
  const canEdit = role === 'owner' || role === 'accountant' || role === 'bookkeeper';
  const myUid = useAuthStore(s => s.user?.uid) || '';
  const [declining, setDeclining] = useState<string | null>(null);
  const [declineReason, setDeclineReason] = useState('');
  const { addEntity, updateEntity, deleteEntity } = useEntityOperations();
  // the orders have their own live query, so their failure is reported on its own: an unreadable
  // order list must never read as "no purchase orders yet" (A-272)
  const { data: purchaseOrders, loading: ordersLoading, error: ordersError, refetch: refetchOrders } = useCollection<PurchaseOrder>('purchaseOrders', { orderByField: 'createdAt', orderDirection: 'desc', limit: 500 });
  const goodsReceipts = useMemo(() => purchaseOrders.flatMap(po => po.receipts || []), [purchaseOrders]);
  const matchSummary = useMemo(() => performThreeWayMatch(purchaseOrders, goodsReceipts, bills), [purchaseOrders, goodsReceipts, bills]);
  const ids = useId();
  const today = formatTzDate(new Date(), workspace?.timezone);

  const [activeTab, setActiveTab] = useState<Tab>('pos');
  const [isCreatingPO, setIsCreatingPO] = useState(false);
  const [poVendorId, setPoVendorId] = useState('');
  const [poExpectedDate, setPoExpectedDate] = useState(today);
  const [poBaseDate, setPoBaseDate] = useState(today);
  const [poItems, setPoItems] = useState<DraftLine[]>([newLine()]);
  const resetNewPo = () => {
    setIsCreatingPO(false);
    setPoVendorId('');
    setPoExpectedDate(today);
    setPoBaseDate(today);
    setPoItems([newLine()]);
  };
  const poCurrency = workspace?.currency || openBooksCurrency();
  // an order keeps its own currency; the match compares amounts in it
  const currencyOfOrder = (poId: string) => purchaseOrders.find(p => p.id === poId)?.currency || poCurrency;
  // K-23 + A-120: evaluate PO approval threshold against the draft total in the workspace currency
  const draftPoTotalCents = useMemo(() => poItems.reduce((sum, l) => {
    const q = Number(l.qty);
    const p = readAmountCents(l.unitPrice, { currency: poCurrency }) ?? 0; // MU-01: the order's minor units
    return sum + (q > 0 && p > 0 ? Math.round(q * p) : 0);
  }, 0), [poItems, poCurrency]);
  const poRule = normalizePoApproval(workspace?.invoiceApproval);
  const asRequest = poOrderNeedsApproval(role, {
    totalAmountCents: draftPoTotalCents,
    settings: workspace?.invoiceApproval,
    currency: workspace?.currency || openBooksCurrency(),
    workspaceCurrency: workspace?.currency || openBooksCurrency(),
  });
  const [receiving, setReceiving] = useState<{ po: PurchaseOrder; refused?: boolean } | null>(null);
  // as it was opened; after a refusal as it is now, so a colleague's delivery is seen and what was typed stays
  const receivingPO = receiving && ((receiving.refused && purchaseOrders.find(po => po.id === receiving.po.id)) || receiving.po);
  const [receivedCondition, setReceivedCondition] = useState<GoodsReceipt['items'][number]['condition']>('good');
  const [receivedDate, setReceivedDate] = useState(today);
  const goods = useGoodsReceived(refetchOrders);
  const [receivedQuantities, setReceivedQuantities] = useState<Record<string, number>>({});
  // A-112/A-113: serials, lot and expiry typed per stock line while receiving; saved onto the receipt's lines
  const [receivedSerials, setReceivedSerials] = useState<Record<string, string>>({});
  const [receivedLots, setReceivedLots] = useState<Record<string, string>>({});
  const [receivedExpiry, setReceivedExpiry] = useState<Record<string, string>>({});
  const [billingPO, setBillingPO] = useState<PurchaseOrder | null>(null);
  const [previewPOId, setPreviewPOId] = useKeptState<string | null>('purchaseOrders.preview', null);
  const previewPO = useMemo(() => previewPOId ? purchaseOrders.find(po => po.id === previewPOId) || null : null, [previewPOId, purchaseOrders]);
  const setPreviewPO = (po: PurchaseOrder | null) => setPreviewPOId(po?.id ?? null);
  const pdfWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const [saving, setSaving] = useState(false);
  const [openOrders, setOpenOrders] = useState<Set<string>>(() => new Set());
  const vendorChoices = useMemo(() => vendorsByOrders(vendors.filter(v => !isArchivedParty(v)), purchaseOrders), [vendors, purchaseOrders]);
  // KBD-2: what this vendor was sent before, then what was ordered from others, then stock item names
  const orderedLines = useMemo(() => pastLines(purchaseOrders, po => po.vendorId, po => po.items), [purchaseOrders]);
  const lineTextsFor = (vendorId: string) => rankLineTexts(orderedLines, vendorId, todayKey()).slice(0, 50);
  const newLineDescriptions = useMemo(() => rankLineTexts(orderedLines, poVendorId, todayKey(), stockItems.map(i => i.name)), [orderedLines, poVendorId, stockItems]);
  const rankedStock = useMemo(() => rankItems(stockItems, orderedLines, poVendorId, todayKey()).items, [stockItems, orderedLines, poVendorId]);
  const lastOrder = useMemo(() => (poVendorId ? lastOrderLines(purchaseOrders, poVendorId) : null), [purchaseOrders, poVendorId]);
  const linesEmpty = poItems.every(l => !l.desc.trim() && !l.unitPrice);
  const billFromOrder = useMemo<Partial<Bill> | undefined>(() => (billingPO
    ? { vendorId: billingPO.vendorId, vendorName: billingPO.vendorName, currency: billingPO.currency, splits: billLinesFromOrder(billingPO), metadata: { poId: billingPO.id, poNumber: billingPO.poNumber } }
    : undefined), [billingPO]);

  const setLine = (key: string, field: keyof Omit<DraftLine, 'key'>, value: string) =>
    setPoItems(lines => lines.map(l => (l.key === key ? { ...l, [field]: value } : l)));

  const handleSavePO = async () => {
    if (saving) return;
    const vendor = vendors.find(v => v.id === poVendorId);
    // MU-01 (review on #1070): each price is read once, in the order currency's minor units; text that is not
    // a plain amount (such as "1e3") or has more decimals than the currency is refused, never saved as 0
    const prices = poItems.map(line => typedMinorUnits(line.unitPrice, poCurrency));
    const badPrice = prices.find(p => p.problem)?.problem;
    if (badPrice) { toast.error(badPrice); return; }
    if (!vendor || poItems.some((i, n) => !i.desc.trim() || !((prices[n].cents ?? 0) > 0) || !(Number(i.qty) > 0))) return;
    const items: PurchaseOrderItem[] = poItems.map((line, n) => {
      const quantity = Number(line.qty);
      const unitPriceCents = prices[n].cents ?? 0;
      return { id: line.key, description: line.desc.trim(), quantity, unitPriceCents, totalCents: Math.round(quantity * unitPriceCents), receivedQuantity: 0, ...(line.itemId ? { itemId: line.itemId } : {}) };
    });
    setSaving(true);
    try {
      const poNumber = nextPoNumber(purchaseOrders, today.slice(0, 4));
      const saved = await addEntity('purchaseOrders', {
        poNumber, vendorId: vendor.id, vendorName: vendor.name, issueDate: today, expectedDeliveryDate: poExpectedDate,
        status: asRequest ? 'pending_approval' : 'approved', ...(asRequest ? { approvalStatus: 'pending' } : {}),
        items, totalAmountCents: items.reduce((sum, i) => sum + i.totalCents, 0),
        currency: workspace?.currency || openBooksCurrency(), receipts: [],
      }, asRequest ? t('purchaseOrdersView.purchaseOrderSentApproval', { poNumber }) : t('purchaseOrdersView.purchaseOrderSaved', { poNumber }));
      if (saved) { poDraft.clear(); resetNewPo(); }
    } finally {
      setSaving(false);
    }
  };

  const openReceive = (po: PurchaseOrder) => {
    setReceiving({ po });
    setReceivedCondition('good');
    setReceivedDate(today);
    setReceivedQuantities(Object.fromEntries(po.items.map(i => [i.id, Math.max(0, i.quantity - (i.receivedQuantity || 0))])));
    setReceivedSerials({});
    setReceivedLots({});
    setReceivedExpiry({});
  };

  /** Why a received stock line's typed serials, lot or expiry cannot be saved, or null. */
  const receivedLineProblem = (poItemId: string): string | null =>
    serialListProblem(receivedSerials[poItemId] || '')
    || lotProblem(receivedLots[poItemId] || '')
    || lotExpiryProblem(receivedExpiry[poItemId] || '');

  const conditionWord = (receipt: GoodsReceipt): string => {
    const words = { good: t('purchaseOrdersView.good'), damaged: t('purchaseOrdersView.damaged'), rejected: t('purchaseOrdersView.sentBack') };
    return words[receipt.items[0]?.condition ?? 'good'];
  };

  const handleSaveGoodsReceipt = async () => {
    const po = receivingPO;
    if (!po || goods.saving) return;
    if (po.items.some(item => item.itemId && receivedLineProblem(item.id))) return;
    const lines = po.items.filter(item => (receivedQuantities[item.id] ?? 0) > 0).map(item => {
      const serials = item.itemId ? parseSerialList(receivedSerials[item.id] || '') : [];
      const lot = item.itemId ? normalizeLot(receivedLots[item.id] || '') : '';
      const expiry = item.itemId ? (receivedExpiry[item.id] || '').trim() : '';
      return {
        poItemId: item.id, quantity: receivedQuantities[item.id],
        ...(serials.length ? { serialNumbers: serials } : {}),
        ...(lot ? { lotNumber: lot } : {}),
        ...(expiry ? { lotExpiryDate: expiry } : {}),
      };
    });
    // a delivery that was not saved has told the person why (a colleague was first, or the line dropped): what was typed stays
    const outcome = await goods.receive(po, { receivedDate, condition: receivedCondition, lines });
    // unanswered: the order stays as it was opened, so a changed delivery is refused if the first one was saved after all
    if (outcome !== 'unknown') setReceiving(outcome === 'saved' ? null : { po, refused: true });
  };

  const handleBillSaved = async (bill: Partial<Bill>) => {
    const po = billingPO;
    if (!po) return;
    const ref = await addEntity('bills', { ...bill, metadata: { ...(bill.metadata || {}), poId: po.id, poNumber: po.poNumber } }, t('purchaseOrdersView.billRecordedFrom', { poNumber: po.poNumber }));
    if (ref) await updateEntity('purchaseOrders', po.id, { status: 'billed', billId: ref.id });
    setBillingPO(null);
  };

  // edit in place (I-22): vendor, delivery date and lines while nothing was received or billed
  const saveOrder = (po: PurchaseOrder, changes: Partial<PurchaseOrder>, message: string) => updateEntity('purchaseOrders', po.id, { ...changes, openedAs: po }, message);
  const toggleOrder = (id: string) => setOpenOrders(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const deletePO = (po: PurchaseOrder) => {
    if (!window.confirm(t('purchaseOrdersView.deletePurchaseOrderCantBe', { poNumber: po.poNumber }))) return;
    inBackground(deleteEntity('purchaseOrders', po.id, t('purchaseOrdersView.deleted', { poNumber: po.poNumber })));
  };

  const decideOrder = (po: PurchaseOrder, approve: boolean, reason?: string) =>
    updateEntity('purchaseOrders', po.id, { openedAs: po, ...orderDecision(approve, myUid, new Date().toISOString(), reason), updatedAt: new Date().toISOString() },
      approve ? t('purchaseOrdersView.approved', { poNumber: po.poNumber }) : t('purchaseOrdersView.declined', { poNumber: po.poNumber }));

  // EU-B5: cancelling is reversible, so it happens at once with Undo; deleting still asks.
  const cancelPO = (po: PurchaseOrder) => {
    const previousStatus = po.status;
    inBackground(changeWithUndo({
      done: t('purchaseOrdersView.cancelled', { poNumber: po.poNumber }),
      undone: t('purchaseOrdersView.cancelledUndone', { poNumber: po.poNumber, status: stateWord(previousStatus) }),
      before: previousStatus,
      after: 'cancelled',
      save: status => updateEntity('purchaseOrders', po.id, { status, openedAs: status === 'cancelled' ? po : { ...po, status: 'cancelled' } }),
    }));
  };

  const tabs: [Tab, string][] = [
    ['pos', t('purchaseOrdersView.purchaseOrders', { count: purchaseOrders.length })],
    ['match', t('purchaseOrdersView.3WayMatchDifferences', { varianceCount: matchSummary.varianceCount })],
    ['receipts', t('purchaseOrdersView.goodsReceived2', { count: goodsReceipts.length })],
  ];
  const statusClass = (status: string) => status === 'received' || status === 'billed' || status === 'matched'
    ? 'bg-[var(--pos)]/10 text-[var(--pos)]' : status === 'cancelled' ? 'bg-[var(--line)] text-[var(--muted)]' : 'bg-[var(--brass-soft)] text-[var(--text)]';

  const poDirty = Boolean(
    poVendorId ||
    poExpectedDate !== poBaseDate ||
    poItems.length !== 1 ||
    poItems.some(l => l.desc.trim() || l.unitPrice || l.qty !== '1' || l.itemId),
  );
  // EASY-6: a half-written order is still there after going to another page
  const poDraftValue = { vendorId: poVendorId, vendorName: vendors.find(v => v.id === poVendorId)?.name || '', expectedDate: poExpectedDate, items: poItems, currency: poCurrency };
  const poDraft = useFormDraft({
    form: 'purchase-order', workspaceId: pdfWorkspaceId, open: isCreatingPO, dirty: poDirty, value: poDraftValue,
    restore: kept => { setPoVendorId(kept.vendorId); setPoExpectedDate(kept.expectedDate); setPoItems(kept.items); },
    // the prices were typed in that currency, so a draft in another one cannot be taken back
    valid: (v: unknown): v is typeof poDraftValue => keptWith(v, ['vendorId', 'expectedDate'], 'items') && v.currency === poCurrency,
  });
  useNewRecord('purchaseOrder', canEdit, () => { setActiveTab('pos'); setPoBaseDate(today); setPoExpectedDate(today); setIsCreatingPO(true); });
  const guardedCloseNewPo = useGuardedClose(poDirty, t('purchaseOrdersView.purchaseOrder'), () => { poDraft.clear(); resetNewPo(); }, isCreatingPO);
  const closeNewPo = () => { if (saving) return; guardedCloseNewPo(); };
  const { dialogProps: newPoDialogProps } = useDialog(closeNewPo, isCreatingPO);
  const receiveDirty = Boolean(
    receivingPO && (
      receivedCondition !== 'good' ||
      receivingPO.items.some(i => (receivedQuantities[i.id] ?? 0) !== Math.max(0, i.quantity - (i.receivedQuantity || 0))) ||
      Object.values(receivedSerials).some(v => v.trim() !== '') ||
      Object.values(receivedLots).some(v => v.trim() !== '') ||
      Object.values(receivedExpiry).some(v => v.trim() !== '')
    ),
  );
  const guardedCloseReceive = useGuardedClose(receiveDirty, t('purchaseOrdersView.goodsReceipt'), () => setReceiving(null), Boolean(receivingPO));
  const closeReceive = () => { if (saving || goods.saving) return; guardedCloseReceive(); };
  const { dialogProps: receiveDialogProps } = useDialog(closeReceive, !!receivingPO);

  return (
    <div className="space-y-6 w-full min-w-0 max-w-6xl mx-auto p-4 sm:p-6 text-[var(--text)]" id="purchase-orders-view">
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={t('purchaseOrdersView.screen')} />
      <PageHeader className="border-b border-[var(--line)] pb-5" icon={<ShoppingCart className="w-6 h-6" aria-hidden="true" />} title={t('purchaseOrdersView.purchaseOrders2')}
        description={<>{poRule.enabled && poRule.thresholdCents > 0 ? t('purchaseOrdersView.orderFromVendorRecordWhat', { amount: formatCurrency(poRule.thresholdCents, workspace?.currency) }) : t('purchaseOrdersView.orderFromVendorRecordWhat2')}</>}>
        {canEdit && (
          <button type="button" onClick={() => { setPoBaseDate(today); setPoExpectedDate(today); setIsCreatingPO(true); }} id="create-po-btn"
            className="px-4 py-2 text-xs font-semibold bg-[var(--brass)] text-[var(--ink)] rounded-lg flex items-center gap-1.5">
            <Plus className="w-3.5 h-3.5" aria-hidden="true" /> {t('purchaseOrdersView.newPurchaseOrder')}
          </button>
        )}
      </PageHeader>

      <div className="flex gap-1 p-1 rounded-lg w-fit max-w-full overflow-x-auto bg-[var(--panel)] border border-[var(--line)]" role="tablist" aria-label={t('purchaseOrdersView.purchaseOrders2')}>
        {tabs.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={activeTab === id} onClick={() => setActiveTab(id)}
            className={`option-state min-h-11 px-4 py-1.5 text-xs font-semibold rounded-md ${activeTab === id ? '' : 'text-[var(--muted)]'}`}>
            {id === 'match' && <ShieldCheck className="w-3.5 h-3.5 inline mr-1" aria-hidden="true" />}{label}
          </button>
        ))}
      </div>

      {activeTab === 'pos' && (
        // A-276: a scrollable region a keyboard can reach (axe scrollable-region-focusable)
        <div className="bg-[var(--surface)] border border-[var(--line)] rounded-lg overflow-x-auto" role="region" aria-label={t('purchaseOrdersView.purchaseOrdersTable')} tabIndex={0}>{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
          {(collectionsLoading || ordersLoading) && <LoadingState what={t('purchaseOrdersView.purchaseOrders3')} />}
          {!collectionsLoading && !ordersLoading && ordersError && (<div role="status" data-orders-notice className="flex flex-col gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3 sm:flex-row sm:items-start">
                    <AlertTriangle size={18} className="mt-0.5 shrink-0 text-[var(--neg)]" aria-hidden="true" />
                    <div className="min-w-0 flex-1 text-sm">
                      <p className="font-semibold text-[var(--text)]">{t('purchaseOrdersView.couldntLoadPurchaseOrders')}</p>
                      <p className="mt-1 text-xs text-[var(--muted)]">{ordersError.message} {t('purchaseOrdersView.ordersAlreadyExistNotShown')}</p>
                    </div>
                    <button type="button" onClick={() => refetchOrders()} className="btn-tonal inline-flex shrink-0 items-center gap-2 text-xs font-bold text-[var(--text)]">
                      <RotateCw size={14} aria-hidden="true" /> {t('billRecordPage.tryAgain')}
                    </button>
                  </div>)}
          {!collectionsLoading && !ordersLoading && !ordersError && purchaseOrders.length === 0 && (<EmptyState
                    title={t('purchaseOrdersView.noPurchaseOrdersYet')}
                    description={t('purchaseOrdersView.purchaseOrderTellsVendorWhat')}
                    actionLabel={canEdit ? t('purchaseOrdersView.newPurchaseOrder') : undefined}
                    onAction={canEdit ? () => setIsCreatingPO(true) : undefined}
                  />)}
          {purchaseOrders.length > 0 && (<TanStackDataGrid
            data={purchaseOrders}
            getRowId={(po) => po.id}
            caption={listText('list.purchaseOrders')}
            columnScope="purchase-orders"
            columnLabel={listText('list.purchaseOrders')}
            rowHeaderColumn="number"
            hidePaginationOnSinglePage

            renderDetail={(po) =>
              openOrders.has(po.id) ? (
                <div className="px-4 pb-4 bg-[var(--panel)]">
                  <>
                    <PurchaseOrderLines po={po} canEdit={canEdit && canChangeOrder(po)} suggestions={lineTextsFor(po.vendorId)} onSave={saveOrder} />
                    <AttachmentsPanel
                      target={{ collection: 'purchaseOrders', id: po.id, label: t('purchaseOrdersView.purchaseOrder2', { poNumber: po.poNumber }) }}
                      workspaceId={po.workspaceId}
                      className="mt-3 border-t border-[var(--line)] pt-3"
                    />
                  </>
                </div>
              ) : null
            }
            columns={[
              {
                id: 'number', header: listText('list.number'), accessorFn: (po) => po.poNumber,
                cell: ({ row: { original: po } }) => (
                  <div className="font-mono font-bold">
                    <button
                      type="button"
                      onClick={() => toggleOrder(po.id)}
                      aria-expanded={openOrders.has(po.id)}
                      aria-label={t('purchaseOrderLines.lines', { poNumber: po.poNumber })}
                      className="inline-flex items-center gap-1"
                    >
                      <DisclosureChevron open={openOrders.has(po.id)} size={14} className="w-3.5 h-3.5" />
                      {po.poNumber}
                    </button>
                  </div>
                ),
              },
              {
                id: 'vendor', header: listText('list.vendor'), accessorFn: (po) => po.vendorName,
                cell: ({ row: { original: po } }) => (
                  <InlineEdit
                    kind="select"
                    value={po.vendorId}
                    display={po.vendorName}
                    label={t('purchaseOrdersView.vendor', { poNumber: po.poNumber })}
                    options={vendorChoices.map((v) => ({ value: v.id, label: v.name }))}
                    canEdit={canEdit && canChangeOrder(po)}
                    onSave={(x) => {
                      const v = vendors.find((vendor) => vendor.id === x);
                      return v ? saveOrder(po, { vendorId: v.id, vendorName: v.name }, t('purchaseOrdersView.vendorChanged')) : undefined;
                    }}
                  />
                ),
              },
              {
                id: 'issued', header: listText('list.issued'), accessorFn: (po) => po.issueDate,
                cell: ({ row: { original: po } }) => <div className="font-mono">{formatDate(po.issueDate)}</div>,
              },
              {
                id: 'expected', header: listText('list.expected'), accessorFn: (po) => po.expectedDeliveryDate,
                cell: ({ row: { original: po } }) => (
                  <div className="font-mono">
                    <InlineEdit
                      kind="date"
                      value={po.expectedDeliveryDate?.slice(0, 10)}
                      display={po.expectedDeliveryDate ? formatDate(po.expectedDeliveryDate) : undefined}
                      label={t('purchaseOrdersView.expectedDelivery', { poNumber: po.poNumber })}
                      placeholder={t('purchaseOrdersView.addDate')}
                      canEdit={canEdit && canMoveDelivery(po)}
                      validate={(x) => (po.issueDate && String(x) < po.issueDate.slice(0, 10) ? t('purchaseOrdersView.deliveryCantBeBeforeOrder') : null)}
                      onSave={(x) => saveOrder(po, { expectedDeliveryDate: String(x) }, t('purchaseOrdersView.expectedDeliverySaved'))}
                    />
                  </div>
                ),
              },
              {
                id: 'total', header: listText('list.amount'), accessorFn: (po) => po.totalAmountCents,
                cell: ({ row: { original: po } }) => <div className="text-right font-mono font-bold">{formatCurrency(po.totalAmountCents, po.currency)}</div>,
              },
              {
                id: 'status', header: listText('list.status'), accessorFn: (po) => po.status,
                cell: ({ row: { original: po } }) => (
                  <div className="text-center">
                    <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-semibold ${statusClass(po.status)}`}>{stateWord(po.status)}</span>
                  </div>
                ),
              },
              {
                id: 'actions',
                header: listText('list.actions'),
                cell: ({ row: { original: po } }) => (
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <>
                      {awaitingApproval(po) &&
                        (() => {
                          const problem = orderDecisionProblem(po, role, myUid);
                          if (problem) return <span className="text-[var(--muted)]">{problem}</span>;
                          if (declining === po.id)
                            return (
                              <span className="inline-flex flex-wrap items-center gap-2">
                                <label htmlFor={`decline-${po.id}`} className="sr-only">
                                  {t('purchaseOrdersView.whyDeclined')}
                                </label>
                                <input
                                  id={`decline-${po.id}`}
                                  value={declineReason}
                                  onChange={(e) => setDeclineReason(e.target.value)}
                                  placeholder={t('expenseClaims.whyOptional')}
                                  className="input-field px-2 py-1 border border-[var(--line)] rounded bg-[var(--panel)]"
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    void decideOrder(po, false, declineReason.trim() || undefined);
                                    setDeclining(null);
                                    setDeclineReason('');
                                  }}
                                  className="font-semibold text-[var(--neg)]"
                                >
                                  {t('purchaseOrdersView.decline')}
                                </button>
                                <button type="button" onClick={() => setDeclining(null)} className="text-[var(--muted)]">
                                  {t('billApproval.cancel')}
                                </button>
                              </span>
                            );
                          return (
                            <>
                              <button
                                type="button"
                                onClick={() => void decideOrder(po, true)}
                                aria-label={t('purchaseOrdersView.approve', { poNumber: po.poNumber })}
                                className="px-2.5 py-1 font-semibold bg-[var(--pos)] text-[var(--on-pos)] rounded-md"
                              >
                                {t('billApproval.approve')}
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeclining(po.id)}
                                aria-label={t('purchaseOrdersView.decline2', { poNumber: po.poNumber })}
                                className="px-2.5 py-1 font-semibold border border-[var(--line)] rounded-md"
                              >
                                {t('purchaseOrdersView.decline')}
                              </button>
                            </>
                          );
                        })()}
                      {canEdit && !awaitingApproval(po) && !['received', 'billed', 'cancelled', 'closed'].includes(po.status) && (
                        <button type="button" onClick={() => openReceive(po)} className="px-2.5 py-1 font-semibold border border-[var(--line)] rounded-md">
                          {t('purchaseOrdersView.receiveGoods')}
                        </button>
                      )}
                      {canEdit && !awaitingApproval(po) && !po.billId && po.status !== 'cancelled' && (
                        <button
                          type="button"
                          onClick={() => setBillingPO(po)}
                          className="px-2.5 py-1 font-semibold bg-[var(--brass)] text-[var(--ink)] rounded-md inline-flex items-center gap-1"
                        >
                          <FileText className="w-3 h-3" aria-hidden="true" /> {t('purchaseOrdersView.createBill')}
                        </button>
                      )}
                      {canEdit && !po.billId && po.status !== 'cancelled' && (
                        <button type="button" onClick={() => cancelPO(po)} className="p-1 text-[var(--muted)]" aria-label={t('purchaseOrdersView.cancel', { poNumber: po.poNumber })} title={t('billApproval.cancel')}>
                          <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                      {po.billId && <span className="text-[var(--muted)]">{t('purchaseOrdersView.billed')}</span>}
                      <button
                        type="button"
                        onClick={() => setPreviewPO(po)}
                        className="p-1 text-[var(--muted)]"
                        aria-label={t('purchaseOrdersView.pdf', { poNumber: po.poNumber })}
                        title={t('purchaseOrdersView.previewDownloadPdf')}
                      >
                        <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                      {canEdit && canDeleteOrder(po) && (
                        <button
                          type="button"
                          onClick={() => deletePO(po)}
                          className="p-1 text-[var(--muted)] hover:text-[var(--neg)]"
                          aria-label={t('purchaseOrdersView.delete', { poNumber: po.poNumber })}
                          title={t('purchaseOrdersView.delete2')}
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </>
                  </div>
                ),
              },
            ]}
          />)}
        </div>
      )}

      {activeTab === 'match' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {([[t('purchaseOrdersView.fullyMatched'), matchSummary.matchedCount], [t('purchaseOrdersView.priceQuantityDifferences'), matchSummary.varianceCount], [t('purchaseOrdersView.awaitingDelivery'), matchSummary.unreceivedCount], [t('purchaseOrdersView.awaitingVendorsBill'), matchSummary.missingBillCount]] as [string, number][]).map(([label, n]) => (
              <div key={label} className="p-4 bg-[var(--surface)] rounded-lg border border-[var(--line)]">
                <div className="text-xs font-semibold text-[var(--muted)] uppercase">{label}</div>
                <div className="text-xl font-mono font-bold mt-1">{n}</div>
              </div>
            ))}
          </div>
          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-lg overflow-x-auto" role="region" aria-label={t('purchaseOrdersView.3WayMatchTable')} tabIndex={0}>{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
            <RowTable
              rowHeaderColumn={false}
              caption={(<>{t('purchaseOrdersView.3WayMatch')}</>)}
              rows={matchSummary.results}
              rowKey={res => res.poId}
              tableClassName="w-full text-left text-xs"
              headRowClassName="border-b border-[var(--line)] text-[var(--muted)] font-semibold uppercase tracking-wider"
              columns={[
                { header: t('purchaseOrdersView.order'), className: "py-3 px-4 font-mono font-bold", headClassName: "py-3 px-4", cell: (res) => res.poNumber },
                { header: t('purchaseOrdersView.ordered'), align: 'right', className: "py-3 px-4 font-mono", headClassName: "py-3 px-4", cell: (res) => formatCurrency(res.poAmountCents, currencyOfOrder(res.poId)) },
                { header: t('purchaseOrderLines.received'), align: 'right', className: "py-3 px-4 font-mono", headClassName: "py-3 px-4", cell: (res) => formatCurrency(res.receiptAmountCents, currencyOfOrder(res.poId)) },
                { header: t('purchaseOrdersView.billed'), align: 'right', className: "py-3 px-4 font-mono", headClassName: "py-3 px-4", cell: (res) => res.billAmountCents > 0 ? formatCurrency(res.billAmountCents, bills.find(b => b.id === res.billId)?.currency || currencyOfOrder(res.poId)) : '—' },
                { header: t('purchaseOrdersView.result'), className: "py-3 px-4 text-center", headClassName: "py-3 px-4 text-center", cell: (res) => <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-semibold ${statusClass(res.status)}`}>{stateWord(res.status)}</span> },
                { header: t('purchaseOrdersView.notes'), className: "py-3 px-4 text-xs", headClassName: "py-3 px-4", cell: (res) => res.discrepancies.length > 0
                        ? <ul className="space-y-0.5 text-[var(--neg)]">{res.discrepancies.map(d => <li key={d}>• {d}</li>)}</ul>
                        : <span className="text-[var(--pos)] inline-flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> {t('purchaseOrdersView.orderReceiptBillAgree')}</span> },
              ]}
            />
          </div>
        </div>
      )}

      {activeTab === 'receipts' && (
        <div className="bg-[var(--surface)] border border-[var(--line)] rounded-lg overflow-x-auto" role="region" aria-label={t('purchaseOrdersView.goodsReceivedTable')} tabIndex={0}>{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
          <TanStackDataGrid
            data={goodsReceipts}
            getRowId={(gr) => gr.id}
            emptyState={
              <EmptyState
                title={t('purchaseOrdersView.nothingReceivedYet')}
                description={t('purchaseOrdersView.recordingWhatArrivedAgainstOrder')}
                actionLabel={canEdit && purchaseOrders.length > 0 ? t('purchaseOrdersView.recordWhatArrived') : undefined}
                onAction={canEdit && purchaseOrders.length > 0 ? () => setActiveTab('pos') : undefined}
              />
            }
            caption={listText('list.goodsReceived')}
            columnScope="purchase-orders-receipts"
            columnLabel={listText('list.goodsReceived')}
            rowHeaderColumn="receipt"
            hidePaginationOnSinglePage

            columns={[
              {
                id: 'receipt', header: listText('list.receipt'), accessorFn: (gr) => gr.receiptNumber,
                cell: ({ row: { original: gr } }) => <div className="font-mono font-bold">{gr.receiptNumber}</div>,
              },
              { id: 'order', header: listText('list.order'), accessorFn: (gr) => gr.poNumber, cell: ({ row: { original: gr } }) => <div className="font-mono">{gr.poNumber}</div> },
              { id: 'vendor', header: listText('list.vendor'), accessorFn: (gr) => gr.vendorName, cell: ({ row: { original: gr } }) => gr.vendorName },
              {
                id: 'date', header: listText('list.date'), accessorFn: (gr) => gr.receivedDate,
                cell: ({ row: { original: gr } }) => <div className="font-mono">{formatDate(gr.receivedDate)}</div>,
              },
              {
                id: 'items', header: listText('list.items'), accessorFn: (gr) => gr.items.map((i) => i.description).join(', '),
                cell: ({ row: { original: gr } }) =>
                  gr.items
                    .map((i) =>
                      [
                        `${i.description} (${i.quantityReceived})`,
                        ...(i.lotNumber ? [`${t('purchaseOrdersView.lot')}: ${i.lotNumber}`] : []),
                        ...(i.lotExpiryDate ? [`${t('purchaseOrdersView.lotExpires')}: ${formatDate(i.lotExpiryDate)}`] : []),
                        ...((i.serialNumbers || []).length ? [`${t('purchaseOrdersView.serialNumbers')}: ${(i.serialNumbers || []).join(', ')}`] : []),
                      ].join(' · '),
                    )
                    .join(', '),
              },
              {
                id: 'status', header: listText('list.condition'), accessorFn: (gr) => conditionWord(gr),
                cell: ({ row: { original: gr } }) => <div className="text-center">{conditionWord(gr)}</div>,
              },
              ...(canEdit ? [{
                id: 'undo', header: listText('list.actions'),
                cell: ({ row: { original: gr } }: { row: { original: GoodsReceipt } }) => {
                  const order = purchaseOrders.find(po => po.id === gr.poId);
                  if (!order || order.billId || order.status === 'billed') return null;
                  return (
                    <button type="button" className="btn-quiet" disabled={goods.saving} aria-busy={goods.saving || undefined} aria-label={t('purchaseOrdersView.takeBackDelivery', { receiptNumber: gr.receiptNumber })}
                      onClick={() => { if (window.confirm(t('purchaseOrdersView.takeBackAsk', { receiptNumber: gr.receiptNumber }))) inBackground(goods.takeBack(gr)); }}>
                      {goods.saving ? t('purchaseOrdersView.takingBack') : t('purchaseOrdersView.takeBack')}
                    </button>
                  );
                },
              }] : []),
            ]}
          />
        </div>
      )}

      {isCreatingPO && (
        <div {...newPoDialogProps} aria-labelledby={`${ids}-new`} className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div role="region" aria-labelledby={`${ids}-new`} tabIndex={0} className="bg-[var(--surface)] rounded-xl shadow-xl max-w-xl w-full max-h-[90vh] overflow-y-auto border border-[var(--line)]">
            <div className="p-4 border-b border-[var(--line)] flex items-center justify-between">
              <h2 id={`${ids}-new`} className="text-sm font-bold">{t('purchaseOrdersView.newPurchaseOrder')}</h2>
              <button type="button" onClick={closeNewPo} className="dialog-close p-1.5 text-[var(--muted)]" aria-label={t('billModal.close')}><X className="w-4 h-4" aria-hidden="true" /></button>
            </div>
            {poDraft.banner}
            <div className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor={`${ids}-vendor`} className="block font-semibold mb-1">{t('billModal.vendor')}</label>
                  <select id={`${ids}-vendor`} value={poVendorId} onChange={e => setPoVendorId(e.target.value)} className={['input-field', inputClass].filter(Boolean).join(' ')}>
                    <option value="">{t('purchaseOrdersView.chooseVendor')}</option>
                    {vendorChoices.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                  </select>
                  {vendors.length === 0 && <p className="mt-1 text-[var(--muted)]">{t('purchaseOrdersView.addVendorPurchasesFirst')}</p>}
                </div>
                <div>
                  <label htmlFor={`${ids}-expected`} className="block font-semibold mb-1">{t('purchaseOrdersView.expectedDelivery2')}</label>
                  <input id={`${ids}-expected`} type="date" value={poExpectedDate} onChange={e => setPoExpectedDate(e.target.value)} className={['input-field', inputClass].filter(Boolean).join(' ')} />
                </div>
              </div>
              <fieldset className="space-y-2">
                <legend className="font-semibold">{t('purchaseOrdersView.items')}</legend>
                {lastOrder && linesEmpty && (
                  <button type="button" onClick={() => setPoItems(lastOrder.lines.map(l => ({ ...l, key: crypto.randomUUID() })))}
                    className="flex items-center gap-1 font-semibold text-[var(--text)] underline-offset-2 link-affordance">
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" /> {lastOrder.lines.length === 1 ? t('purchaseOrdersView.sameAsLastOrder1', { poNumber: lastOrder.poNumber }) : t('purchaseOrdersView.sameAsLastOrderLines', { poNumber: lastOrder.poNumber, count: lastOrder.lines.length })}
                  </button>
                )}
                <datalist id={`${ids}-new-po-descs`}>{newLineDescriptions.map(d => <option key={d} value={d} />)}</datalist>
                {poItems.map((line, n) => (
                  <div key={line.key} className="grid grid-cols-6 gap-2">
                    {stockItems.length > 0 && (
                      <select aria-label={t('purchaseOrdersView.itemStockItem', { n: n + 1 })} value={line.itemId}
                        onChange={e => {
                          const stock = stockItems.find(it => it.id === e.target.value);
                          setPoItems(lines => lines.map(l => (l.key === line.key ? {
                            ...l, itemId: e.target.value,
                            ...(stock && !l.desc.trim() ? { desc: stock.name } : {}),
                            ...(stock && !l.unitPrice && stock.unitCostCents ? { unitPrice: formatDecimal(stock.unitCostCents, poCurrency) } : {}),
                          } : l)));
                        }}
                        className={`input-field ${inputClass} col-span-6`}>
                        <option value="">{t('purchaseOrdersView.notStockItem')}</option>
                        {rankedStock.map(it => <option key={it.id} value={it.id}>{it.name}</option>)}
                      </select>
                    )}
                    <input aria-label={t('purchaseOrdersView.itemDescription', { n: n + 1 })} list={`${ids}-new-po-descs`} placeholder={t('purchaseOrdersView.description')} value={line.desc} onChange={e => setLine(line.key, 'desc', e.target.value)} className={`input-field ${inputClass} col-span-6 sm:col-span-3`} />
                    <input aria-label={t('purchaseOrdersView.itemQuantity', { n: n + 1 })} type="number" min="0" step="any" value={line.qty} onChange={e => setLine(line.key, 'qty', e.target.value)} className={`input-field ${inputClass} col-span-2 text-center sm:col-span-1`} />
                    <input aria-label={t('purchaseOrdersView.itemUnitPrice', { n: n + 1 })} type="number" min="0" step={amountStep(poCurrency)} placeholder={t('purchaseOrderLines.unitPrice')} value={line.unitPrice} onChange={e => setLine(line.key, 'unitPrice', e.target.value)} className={`input-field ${inputClass} col-span-4 text-end font-mono sm:col-span-2`} />
                  </div>
                ))}
              </fieldset>
              <button type="button" onClick={() => setPoItems(lines => [...lines, newLine()])} className="font-semibold flex items-center gap-1"><Plus className="w-3.5 h-3.5" aria-hidden="true" /> {t('purchaseOrdersView.addItem')}</button>
              <div className="pt-3 flex items-center justify-end gap-2">
                <button type="button" onClick={closeNewPo} className="px-4 py-2 font-semibold border border-[var(--line)] rounded-lg">{t('billApproval.cancel')}</button>
                <button type="button" disabled={saving} aria-busy={saving || undefined} onClick={handleSavePO} className="px-4 py-2 font-semibold bg-[var(--brass)] text-[var(--ink)] rounded-lg flex items-center gap-1.5 disabled:opacity-50">
                  <Check className="w-3.5 h-3.5" aria-hidden="true" /> {saving ? t('purchaseOrdersView.saving') : asRequest ? t('purchaseOrdersView.sendApproval') : t('purchaseOrdersView.savePurchaseOrder')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {receivingPO && (
        <div {...receiveDialogProps} aria-labelledby={`${ids}-receive`} className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div role="region" aria-labelledby={`${ids}-receive`} tabIndex={0} className="bg-[var(--surface)] rounded-xl shadow-xl max-w-md w-full max-h-[90vh] overflow-y-auto border border-[var(--line)]">
            <div className="p-4 border-b border-[var(--line)] flex items-center justify-between">
              <h2 id={`${ids}-receive`} className="text-sm font-bold">{t('purchaseOrdersView.goodsReceived', { poNumber: receivingPO.poNumber })}</h2>
              <button type="button" onClick={closeReceive} className="dialog-close p-1.5 text-[var(--muted)]" aria-label={t('billModal.close')}><X className="w-4 h-4" aria-hidden="true" /></button>
            </div>
            <div className="p-5 space-y-4 text-xs">
              <div>
                <label htmlFor={`${ids}-received-on`} className="block font-semibold mb-1">{t('purchaseOrdersView.receivedOn')}</label>
                <input id={`${ids}-received-on`} type="date" value={receivedDate} onChange={e => setReceivedDate(e.target.value)} className={['input-field', inputClass].join(' ')} />
              </div>
              <div>
                <label htmlFor={`${ids}-condition`} className="block font-semibold mb-1">{t('purchaseOrdersView.condition')}</label>
                <select id={`${ids}-condition`} value={receivedCondition} onChange={e => setReceivedCondition(e.target.value as typeof receivedCondition)} className={['input-field', inputClass].filter(Boolean).join(' ')}>
                  <option value="good">{t('purchaseOrdersView.good')}</option>
                  <option value="damaged">{t('purchaseOrdersView.damagedFlagDifference')}</option>
                  <option value="rejected">{t('purchaseOrdersView.rejectedNotCountedAsReceived')}</option>
                </select>
              </div>
              <fieldset className="space-y-2">
                <legend className="font-semibold">{t('purchaseOrdersView.quantitiesDeliveredNow')}</legend>
                {receivingPO.items.map(item => {
                  const problem = item.itemId ? receivedLineProblem(item.id) : null;
                  return (
                    <div key={item.id} className="p-2 rounded-lg border border-[var(--line)] space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor={`${ids}-q-${item.id}`}>{item.description} <span className="text-[var(--muted)]">{t('purchaseOrdersView.soFar', { receivedQuantity: item.receivedQuantity || 0, quantity: item.quantity })}</span></label>
                        <input id={`${ids}-q-${item.id}`} type="number" min="0" step="any" value={receivedQuantities[item.id] ?? 0}
                          onChange={e => setReceivedQuantities({ ...receivedQuantities, [item.id]: Number(e.target.value) || 0 })}
                          className="input-field w-20 p-1 bg-[var(--panel)] border border-[var(--line)] rounded-md text-center" />
                      </div>
                      {item.itemId && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <label className="flex flex-col gap-1">{t('purchaseOrdersView.serialNumbers')}
                            <input value={receivedSerials[item.id] || ''} placeholder={t('purchaseOrdersView.separatedCommas')} dir="auto"
                              aria-label={t('purchaseOrdersView.serialNumbers2', { description: item.description })}
                              onChange={e => setReceivedSerials({ ...receivedSerials, [item.id]: e.target.value })}
                              className="input-field p-1 bg-[var(--panel)] border border-[var(--line)] rounded-md" />
                          </label>
                          <label className="flex flex-col gap-1">{t('purchaseOrdersView.lot')}
                            <input value={receivedLots[item.id] || ''} placeholder={t('purchaseOrdersView.lotBatch')} dir="auto"
                              aria-label={t('purchaseOrdersView.lot2', { description: item.description })}
                              onChange={e => setReceivedLots({ ...receivedLots, [item.id]: e.target.value })}
                              className="input-field p-1 bg-[var(--panel)] border border-[var(--line)] rounded-md" />
                          </label>
                          <label className="flex flex-col gap-1">{t('purchaseOrdersView.lotExpires')}
                            <input type="date" value={receivedExpiry[item.id] || ''}
                              aria-label={t('purchaseOrdersView.lotExpiry', { description: item.description })}
                              onChange={e => setReceivedExpiry({ ...receivedExpiry, [item.id]: e.target.value })}
                              className="input-field p-1 bg-[var(--panel)] border border-[var(--line)] rounded-md" />
                          </label>
                        </div>
                      )}
                      {item.itemId && (
                        <p className="text-[var(--muted)]">{t('purchaseOrdersView.serialsLotExpiryRecordedTraceability')}</p>
                      )}
                      {problem && <p role="alert" className="text-[var(--warn)]">{problem}</p>}
                    </div>
                  );
                })}
              </fieldset>
              <div className="pt-3 flex items-center justify-end gap-2">
                <button type="button" onClick={closeReceive} className="px-4 py-2 font-semibold border border-[var(--line)] rounded-lg">{t('billApproval.cancel')}</button>
                <button type="button" aria-busy={goods.saving || undefined} disabled={goods.saving || !receivedDate || !receivingPO.items.some(item => (receivedQuantities[item.id] ?? 0) > 0) || receivingPO.items.some(item => item.itemId && receivedLineProblem(item.id))} onClick={handleSaveGoodsReceipt} className="px-4 py-2 font-semibold bg-[var(--brass)] text-[var(--ink)] rounded-lg flex items-center gap-1.5 disabled:opacity-50">
                  <Check className="w-3.5 h-3.5" aria-hidden="true" /> {goods.saving ? t('purchaseOrdersView.saving') : t('purchaseOrdersView.save')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <BillModal
        isOpen={!!billingPO}
        onClose={() => setBillingPO(null)}
        onSave={handleBillSaved}
        vendors={vendors}
        accounts={accounts}
        initialBill={billFromOrder}
      />
      {previewPO && pdfWorkspaceId && (
        <PdfPreviewModal isOpen onClose={() => setPreviewPO(null)} title={t('purchaseOrdersView.purchaseOrder2', { poNumber: previewPO.poNumber })}
          documentType="purchaseOrder" documentId={previewPO.id} workspaceId={pdfWorkspaceId} filename={`purchase_order_${previewPO.poNumber}.pdf`} />
      )}
    </div>
  );
};

export default function PurchaseOrdersViewScreen() {
  return <LinkedRecordBoundary types={['purchaseOrder']}><PurchaseOrdersView /></LinkedRecordBoundary>;
}
