import { LinkedRecordBoundary } from '../common/LinkedRecordPage';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { AssetInlineDetails } from './AssetInlineDetails';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import React, { useMemo, useState } from 'react';
import { Building, Check, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import type { ChartAccount, FixedAsset } from '../../types';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { runCommand, commandErrorMessage } from '../../lib/runCommand';
import { depreciationThrough } from '../../lib/depreciationEngine';
import { formatCurrency, formatDate, formatDecimal, formatTzDate, isAmountText, parseAmountToCents } from '../../lib/utils';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import DisposeAssetDialog from './DisposeAssetDialog';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import TransferAssetDialog from './TransferAssetDialog';
import AssetLabels from './AssetLabels';
import { assetMatches, missingTags } from '../../lib/assetTags';
import { ASSET_REGISTER_HEADERS, assetRegisterRows } from '../../lib/assetRegisterExport';
import { downloadCsv } from '../../lib/csvExport';
import { ConstructionActions } from './ConstructionActions';
import DepreciationScheduleTable from './DepreciationScheduleTable';
import { assetCandidates } from '../../lib/assetFromBill';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

/**
 * Fixed asset register (R-06). Assets are saved in the database ('assets'); depreciation is posted
 * by the month-end run on the server (POST /api/v1/workspaces/:id/periods/:month/depreciation),
 * one entry for all assets, which also records how far each asset is depreciated. Buying the
 * asset itself is recorded as usual (a bill or a transaction to the asset account).
 */

const inputClass = 'w-full p-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]';

function previousMonth(today: string): string {
  const [y, m] = today.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

const byName = (pattern: RegExp, type: string) => (a: ChartAccount) => pattern.test(a.name) && String(a.type).toLowerCase() === type;

export const FixedAssetsView: React.FC = () => {
  const bookCurrency = useBookCurrency();
  const assets = useLedgerStore(s => s.assets) as FixedAsset[] | undefined;
  const accounts = useLedgerStore(s => s.accounts) as ChartAccount[] | undefined;
  const bills = useLedgerStore(s => s.bills);
  const { loading } = useLedgerCollections('assets', 'bills');
  const dataHealth = useScreenDataHealth(['assets', 'bills']);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const { addEntity, updateEntity } = useEntityOperations();
  const role = useCurrentRole();
  const canWrite = role !== 'viewer';

  const today = formatTzDate(new Date(), workspace?.timezone);
  const [runMonth, setRunMonth] = useState(() => previousMonth(today));
  const [running, setRunning] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  // X-03: the asset being sold or scrapped, and the one whose disposal is being undone
  const [disposing, setDisposing] = useState<FixedAsset | null>(null);
  const [moving, setMoving] = useState<FixedAsset | null>(null);
  const [undoing, setUndoing] = useState('');
  // X-02: the asset whose depreciation schedule is open
  const [scheduleOf, setScheduleOf] = useState('');
  const [form, setForm] = useState(() => ({
    name: '', cost: '', salvage: '0', years: '5', purchaseDate: today, method: 'straight-line' as FixedAsset['depreciationMethod'],
    assetAccountId: '', expenseAccountId: '', accumulatedAccountId: '',
    /** X-01: the bill line it comes from ("billId#line"), if picked */
    source: '',
    /** X-09: still being built (construction in progress) */
    building: false,
  }));
  const [baseForm, setBaseForm] = useState(form);
  const addAssetDirty = JSON.stringify(form) !== JSON.stringify(baseForm);
  const closeAddAsset = useGuardedClose(addAssetDirty, 'fixed asset', () => {
    setIsAdding(false);
    setForm(baseForm);
  }, isAdding);
  const { dialogProps: addAssetDialogProps, titleId: addAssetTitleId } = useDialog(closeAddAsset, isAdding);

  const list = useMemo(() => assets || [], [assets]);
  // X-07: asset tags, labels and finding an asset by what a label says
  const [find, setFind] = useState('');
  const [labels, setLabels] = useState(false);
  const [tagging, setTagging] = useState(false);
  const shown = list.filter(a => assetMatches(a, find));
  const untagged = missingTags(list);
  // PREV-0 (write-in-loop): only confirmed saves are counted, and a change of books stops the run
  const giveTags = async () => {
    if (tagging) return;
    const books = useAuthStore.getState().currentWorkspaceId;
    const sameBooks = () => useAuthStore.getState().currentWorkspaceId === books;
    setTagging(true);
    try {
      let saved = 0;
      for (const t of untagged) {
        if (!sameBooks()) return;
        // a refused save already said why (and counts as not saved); the other assets are still tagged
        const ok = await updateEntity('assets', t.id, { assetTag: t.assetTag }).then(Boolean, () => false);
        if (ok) saved++;
      }
      if (!sameBooks()) return;
      const failed = untagged.length - saved;
      if (failed === 0) toast.success(`${saved} asset${saved === 1 ? '' : 's'} tagged`);
      else toast.error(`${saved} of ${untagged.length} assets tagged; ${failed} not saved (see the messages above).`);
    } finally {
      setTagging(false);
    }
  };
  const chart = useMemo(() => (accounts || []).filter(a => !a.isArchived), [accounts]);
  const assetAccounts = chart.filter(a => String(a.type).toLowerCase() === 'asset');
  const expenseAccounts = chart.filter(a => ['expense', 'cost_of_goods'].includes(String(a.type).toLowerCase()));
  const fromBills = useMemo(() => assetCandidates(bills || [], chart, list, workspace?.currency || openBooksCurrency(), workspace), [bills, chart, list, workspace]);
  const pickBillLine = (key: string) => {
    const c = fromBills.find(x => `${x.billId}#${x.line}` === key);
    if (!c) { setForm(f => ({ ...f, source: '' })); return; }
    setForm(f => ({ ...f, source: key, name: c.name, cost: formatDecimal(c.costCents, workspace?.currency || openBooksCurrency()), purchaseDate: c.date || f.purchaseDate, assetAccountId: c.accountId }));
  };

  const totals = useMemo(() => {
    // what is still owned: sold or scrapped assets are off the books
    const owned = list.filter(a => a.status !== 'disposed');
    const cost = owned.reduce((s, a) => s + (a.purchasePriceCents || 0), 0);
    const accumulated = owned.reduce((s, a) => s + (a.accumulatedDepreciationCents || 0), 0);
    return { cost, accumulated, book: cost - accumulated };
  }, [list]);
  const dueForRun = list.filter(a => a.status !== 'disposed' && depreciationThrough(a, runMonth) > (a.accumulatedDepreciationCents || 0));

  const undoDisposal = async (asset: FixedAsset) => {
    if (!workspace?.id) return;
    setUndoing(asset.id);
    try {
      await runCommand({
        path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/assets/${encodeURIComponent(asset.id)}/disposal`,
        method: 'DELETE',
      });
      toast.success(`${asset.name} is back on the books; its disposal entry is void`);
    } catch (err) {
      toast.error(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      setUndoing('');
    }
  };

  // X-05: undo the latest move
  const undoMove = async (asset: FixedAsset) => {
    if (!workspace?.id) return;
    setUndoing(asset.id);
    try {
      await runCommand({
        path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/assets/${encodeURIComponent(asset.id)}/transfer`,
        method: 'DELETE',
      });
      toast.success(`${asset.name} is back where it was`);
    } catch (err) {
      toast.error(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      setUndoing('');
    }
  };

  const openForm = () => {
    const next = {
      name: '',
      cost: '',
      salvage: '0',
      years: '5',
      purchaseDate: today,
      method: 'straight-line' as FixedAsset['depreciationMethod'],
      assetAccountId: '',
      expenseAccountId: form.expenseAccountId || expenseAccounts.find(byName(/depreciation/i, 'expense'))?.id || '',
      accumulatedAccountId: form.accumulatedAccountId || assetAccounts.find(byName(/accumulated depreciation/i, 'asset'))?.id || '',
      source: '',
      building: false,
    };
    setForm(next);
    setBaseForm(next);
    setIsAdding(true);
  };

  const saveAsset = async () => {
    if (!isAmountText(form.cost, { complete: true })) return toast.error('Enter the asset name and its cost');
    if (form.salvage.trim() && !isAmountText(form.salvage, { complete: true })) return toast.error('The salvage value must be between 0 and the cost');
    // MU-01: typed in the workspace currency, so its own minor units (¥ whole, KWD three decimals)
    const cost = parseAmountToCents(form.cost, { currency: workspace?.currency || openBooksCurrency() });
    const salvage = parseAmountToCents(form.salvage, { currency: workspace?.currency || openBooksCurrency() });
    const years = Number(form.years);
    if (!form.name.trim() || cost <= 0) return toast.error('Enter the asset name and its cost');
    if (salvage < 0 || salvage > cost) return toast.error('The salvage value must be between 0 and the cost');
    if (!(years > 0 && years <= 100)) return toast.error('Useful life must be between 0 and 100 years');
    if (!form.expenseAccountId || !form.accumulatedAccountId) return toast.error('Choose the depreciation expense and accumulated depreciation accounts');
    if (form.building && !form.assetAccountId) return toast.error('Choose the construction-in-progress account its costs are posted to');
    const asset: Omit<FixedAsset, 'id' | 'uid' | 'workspaceId' | 'createdAt'> = {
      name: form.name.trim(),
      purchaseDate: form.purchaseDate,
      purchasePriceCents: cost,
      salvageValueCents: salvage,
      usefulLifeYears: years,
      depreciationMethod: form.method,
      accumulatedDepreciationCents: 0,
      status: form.building ? 'in_progress' : 'active',
      ...(form.assetAccountId ? { assetAccountId: form.assetAccountId } : {}),
      expenseAccountId: form.expenseAccountId,
      accumulatedAccountId: form.accumulatedAccountId,
      ...(form.source ? { sourceBillId: form.source.split('#')[0], sourceBillLine: Number(form.source.split('#')[1]) } : {}),
    };
    await addEntity('assets', asset, `"${asset.name}" added to the register`);
    setIsAdding(false);
    setForm(f => ({ ...f, name: '', cost: '', salvage: '0', source: '', building: false }));
  };

  const runDepreciation = async () => {
    if (!workspace?.id) return;
    setRunning(true);
    try {
      const data = await runCommand<{ assets?: number; totalCents?: number }>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/periods/${runMonth}/depreciation`,
        method: 'POST',
        body: {},
      });
      toast.success(data.assets ? `Posted ${formatCurrency(data.totalCents, bookCurrency)} depreciation for ${runMonth} (${data.assets} asset${data.assets === 1 ? '' : 's'}).` : `Nothing to post for ${runMonth}: everything is up to date.`);
    } catch (err) {
      toast.error(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="w-full min-w-0 space-y-6 max-w-6xl mx-auto p-4 sm:p-6" id="fixed-assets-view">
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what="this register" />
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[var(--line)] pb-5">
        <div>
          <h1 className="text-xl font-bold text-[var(--text)] flex items-center gap-2">
            <Building className="w-5 h-5" aria-hidden="true" /> Fixed Asset Register
          </h1>
          <p className="text-sm text-[var(--muted)] mt-1">Equipment, vehicles and other long-lived assets, depreciated once a month.</p>
        </div>
        {canWrite && (
          <div className="flex items-end gap-2 flex-wrap">
            <div>
              <label htmlFor="dep-month" className="block text-xs font-semibold text-[var(--muted)] mb-1">Depreciation month</label>
              <input id="dep-month" type="month" value={runMonth} onChange={e => e.target.value && setRunMonth(e.target.value)} className={['input-field', inputClass].filter(Boolean).join(' ')} />
            </div>
            <button type="button" onClick={runDepreciation} disabled={running || dueForRun.length === 0}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--brass)] text-[var(--ink)] disabled:opacity-50"
              title={dueForRun.length === 0 ? 'Nothing to depreciate for this month' : undefined}>
              Post depreciation{dueForRun.length ? ` (${dueForRun.length})` : ''}
            </button>
            <button type="button" onClick={openForm} className="px-4 py-2 text-sm font-semibold rounded-lg border border-[var(--line)] text-[var(--text)] inline-flex items-center gap-1.5">
              <Plus className="w-4 h-4" aria-hidden="true" /> Add asset
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {[
          { label: 'Cost', value: totals.cost, note: `${list.length} asset${list.length === 1 ? '' : 's'}` },
          { label: 'Accumulated depreciation', value: totals.accumulated, note: 'Posted so far' },
          { label: 'Book value', value: totals.book, note: 'Cost less depreciation' },
        ].map(card => (
          <div key={card.label} className="p-4 rounded-lg border border-[var(--line)] bg-[var(--surface)]">
            <div className="text-xs font-semibold text-[var(--muted)] uppercase">{card.label}</div>
            <div className="text-xl font-mono font-bold text-[var(--text)] mt-1.5">{formatCurrency(card.value, bookCurrency)}</div>
            <div className="text-xs text-[var(--muted)] mt-1">{card.note}</div>
          </div>
        ))}
      </div>

      {list.length > 0 && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs font-semibold text-[var(--muted)]">Find (name, tag or place; a scanned label types its tag here)
            <input type="search" value={find} onChange={e => setFind(e.target.value)} className={`input-field ${inputClass} block`} />
          </label>
          {canWrite && untagged.length > 0 && (
            <button type="button" disabled={tagging} onClick={() => void giveTags()} className="px-3 py-2 text-xs font-semibold rounded-lg border border-[var(--line)] text-[var(--text)] disabled:opacity-50">Give tags ({untagged.length})</button>
          )}
          <button type="button" onClick={() => setLabels(true)} className="px-3 py-2 text-xs font-semibold rounded-lg border border-[var(--line)] text-[var(--text)]">Print labels</button>
          {/* BD-08: the whole register as a spreadsheet */}
          <button type="button" onClick={() => downloadCsv(`fixed-asset-register-${today}.csv`, ASSET_REGISTER_HEADERS, assetRegisterRows(list, chart))} className="px-3 py-2 text-xs font-semibold rounded-lg border border-[var(--line)] text-[var(--text)]">Export register</button>
        </div>
      )}
      {labels && <AssetLabels assets={shown} company={workspace?.name || ''} onClose={() => setLabels(false)} />}

      {list.length === 0 ? (
        // a register the session already knows is empty gets the words; still arriving gets the spinner
        loading ? <LoadingState what="assets" /> : (
          <EmptyState
            title="No fixed assets yet"
            description="Equipment, vehicles or computers the business bought show here; the month-end close posts their depreciation."
            actionLabel={canWrite ? 'Add your first asset' : undefined}
            onAction={canWrite ? () => setIsAdding(true) : undefined}
          />
        )
      ) : (
        <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] overflow-x-auto">
          <TanStackDataGrid
caption={"Fixed assets"}
data={shown}
getRowId={asset => asset.id}
columnScope="fixed-assets"
columnLabel={"Fixed assets"}
rowHeaderColumn="asset"
hidePaginationOnSinglePage
renderDetail={asset => (scheduleOf === asset.id && (<DepreciationScheduleTable asset={asset} currency={workspace?.currency || openBooksCurrency()} />))}
columns={[
{ id: 'asset', header: "Asset", accessorFn: asset => asset.name, cell: ({ row: { original: asset } }) => (<><AssetInlineDetails asset={asset} currency={workspace?.currency || openBooksCurrency()} />
                    <div className="text-xs text-[var(--muted)] font-normal">{asset.status === 'in_progress' ? 'Being built (construction in progress)' : asset.depreciationMethod === 'declining-balance' ? 'Declining balance' : 'Straight line'}{asset.status === 'disposed' ? ' · disposed' : ''}</div>
                    {asset.placedInService && <div className="text-xs text-[var(--muted)] font-normal">In service since {formatDate(asset.placedInService.date)} (building started {formatDate(asset.placedInService.startedOn)})</div>}
                    {(asset.transfers || []).slice(-1).map(m => (
                      <div key={`${m.date}-${m.description}`} className="text-xs text-[var(--muted)] font-normal">{m.description} on {formatDate(m.date)}</div>
                    ))}
                    {(asset.partialDisposals || []).map(p => (
                      <div key={p.transactionId} className="text-xs text-[var(--muted)] font-normal">
                        {p.percent}% {p.proceedsCents > 0 ? 'sold' : 'scrapped'} {formatDate(p.date)}{p.gainLossCents ? ` · ${p.gainLossCents > 0 ? 'gain' : 'loss'} ${formatCurrency(Math.abs(p.gainLossCents), bookCurrency)}` : ''}
                      </div>
                    ))}
                    <button type="button" aria-expanded={scheduleOf === asset.id} onClick={() => setScheduleOf(scheduleOf === asset.id ? '' : asset.id)}
                      className="mt-1 text-xs font-semibold text-[var(--brass-text)] hover:underline">
                      {scheduleOf === asset.id ? 'Hide schedule' : 'Schedule'}<span className="sr-only"> of {asset.name}</span>
                    </button></>) },
{ id: 'bought', header: "Bought", accessorFn: asset => asset.purchaseDate, cell: ({ row: { original: asset } }) => (formatDate(asset.purchaseDate)) },
{ id: 'cost', header: "Cost", accessorFn: asset => asset.purchasePriceCents, cell: ({ row: { original: asset } }) => (<div className="text-end tabular-nums">{formatCurrency(asset.purchasePriceCents, bookCurrency)}</div>) },
{ id: 'life', header: "Life", accessorFn: asset => asset.usefulLifeYears, cell: ({ row: { original: asset } }) => (<div className="text-end tabular-nums">{<>{asset.usefulLifeYears} yr</>}</div>) },
{ id: 'depreciated', header: "Depreciated", accessorFn: asset => asset.accumulatedDepreciationCents, cell: ({ row: { original: asset } }) => (<div className="text-end tabular-nums">{formatCurrency(asset.accumulatedDepreciationCents || 0, bookCurrency)}</div>) },
{ id: 'book-value', header: "Book value", accessorFn: asset => (asset.purchasePriceCents || 0) - (asset.accumulatedDepreciationCents || 0), enableSorting: false, cell: ({ row: { original: asset } }) => (<div className="text-end tabular-nums">{asset.status === 'disposed' ? '—' : formatCurrency((asset.purchasePriceCents || 0) - (asset.accumulatedDepreciationCents || 0), bookCurrency)}</div>) },
{ id: 'posted-through', header: "Posted through", accessorFn: asset => asset.depreciatedThrough, cell: ({ row: { original: asset } }) => (asset.status === 'disposed' && asset.disposedOn
                      ? <>{(asset.disposalProceedsCents || 0) > 0 ? 'Sold' : 'Scrapped'} {formatDate(asset.disposedOn)}{asset.disposalGainLossCents ? ` · ${asset.disposalGainLossCents > 0 ? 'gain' : 'loss'} ${formatCurrency(Math.abs(asset.disposalGainLossCents), bookCurrency)}` : ''}</>
                      : asset.status === 'in_progress' ? `Being built since ${formatDate(asset.purchaseDate)}` : asset.depreciatedThrough || 'not yet') },
...(canWrite ? [{ id: 'actions', header: "Actions", enableSorting: false, cell: ({ row: { original: asset } }: { row: { original: FixedAsset } }) => (<div className="text-end tabular-nums">{<>{asset.status !== 'disposed' ? (
                        <button type="button" onClick={() => setDisposing(asset)} className="text-xs font-semibold text-[var(--brass-text)] hover:underline">
                          Sell or scrap<span className="sr-only"> {asset.name}</span>
                        </button>
                      ) : asset.disposalTransactionId ? (
                        <button type="button" disabled={undoing === asset.id} onClick={() => void undoDisposal(asset)} className="text-xs font-semibold text-[var(--muted)] hover:underline disabled:opacity-50">
                          Undo disposal<span className="sr-only"> of {asset.name}</span>
                        </button>
                      ) : null}
                      {workspace && <ConstructionActions asset={asset} accounts={chart} workspaceId={workspace.id} today={today} currency={workspace.currency || openBooksCurrency()} />}
                      {asset.status !== 'disposed' && (
                        <button type="button" onClick={() => setMoving(asset)} className="block ml-auto mt-1 text-xs font-semibold text-[var(--brass-text)] hover:underline">
                          Move<span className="sr-only"> {asset.name}</span>
                        </button>
                      )}
                      {asset.status !== 'disposed' && (asset.transfers || []).length > 0 && (
                        <button type="button" disabled={undoing === asset.id} onClick={() => void undoMove(asset)} className="block ml-auto mt-1 text-xs font-semibold text-[var(--muted)] hover:underline disabled:opacity-50">
                          Undo last move<span className="sr-only"> of {asset.name}</span>
                        </button>
                      )}
                      {asset.status !== 'disposed' && (asset.partialDisposals || []).length > 0 && (
                        <button type="button" disabled={undoing === asset.id} onClick={() => void undoDisposal(asset)} className="block ml-auto mt-1 text-xs font-semibold text-[var(--muted)] hover:underline disabled:opacity-50">
                          Undo last part sold<span className="sr-only"> of {asset.name}</span>
                        </button>
                      )}</>}</div>) }] : [])
]}
/>
        </div>
      )}

      {disposing && workspace && (
        <DisposeAssetDialog asset={disposing} accounts={chart} workspaceId={workspace.id} today={today} currency={workspace.currency || openBooksCurrency()} onClose={() => setDisposing(null)} />
      )}
      {moving && workspace && (
        <TransferAssetDialog asset={moving} accounts={chart} workspaceId={workspace.id} today={today} currency={workspace.currency || openBooksCurrency()} onClose={() => setMoving(null)} />
      )}

      {isAdding && (
        <div {...addAssetDialogProps} className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
          <div className="rounded-xl shadow-xl max-w-lg w-full overflow-hidden border border-[var(--line)] bg-[var(--surface)]">
            <div className="p-4 border-b border-[var(--line)] flex items-center justify-between">
              <h2 id={addAssetTitleId} className="text-sm font-bold text-[var(--text)]">Add a fixed asset</h2>
              <button type="button" onClick={closeAddAsset} className="p-1.5 text-[var(--muted)] rounded-md" aria-label="Close">
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              {fromBills.length > 0 && (
                <div>
                  <label htmlFor="asset-from-bill" className="block font-semibold text-[var(--text)] mb-1">From a bill (optional)</label>
                  <select id="asset-from-bill" value={form.source} onChange={e => pickBillLine(e.target.value)} className={['input-field', inputClass].filter(Boolean).join(' ')}>
                    <option value="">Not from a bill</option>
                    {fromBills.map(c => <option key={`${c.billId}#${c.line}`} value={`${c.billId}#${c.line}`}>{c.label}</option>)}
                  </select>
                </div>
              )}
              <label className="flex items-start gap-2 text-[var(--text)]">
                <input type="checkbox" className="mt-0.5" checked={form.building} onChange={e => setForm({ ...form, building: e.target.checked })} />
                <span>Still being built (construction in progress): costs are added as they come in, and it starts depreciating once it is placed in service</span>
              </label>
              <div>
                <label htmlFor="asset-name" className="block font-semibold text-[var(--text)] mb-1">Name</label>
                <input id="asset-name" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="e.g. Delivery van" className={['input-field', inputClass].filter(Boolean).join(' ')} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="asset-cost" className="block font-semibold text-[var(--text)] mb-1">Cost</label>
                  <input id="asset-cost" inputMode="decimal" value={form.cost} onChange={e => setForm({ ...form, cost: e.target.value })} placeholder="4500.00" className={`input-field ${inputClass} font-mono`} />
                </div>
                <div>
                  <label htmlFor="asset-salvage" className="block font-semibold text-[var(--text)] mb-1">Value at the end (salvage)</label>
                  <input id="asset-salvage" inputMode="decimal" value={form.salvage} onChange={e => setForm({ ...form, salvage: e.target.value })} className={`input-field ${inputClass} font-mono`} />
                </div>
                <div>
                  <label htmlFor="asset-years" className="block font-semibold text-[var(--text)] mb-1">Useful life (years)</label>
                  <input id="asset-years" type="number" min="0.5" step="0.5" value={form.years} onChange={e => setForm({ ...form, years: e.target.value })} className={['input-field', inputClass].filter(Boolean).join(' ')} />
                </div>
                <div>
                  <label htmlFor="asset-date" className="block font-semibold text-[var(--text)] mb-1">{form.building ? 'Building started on' : 'Bought on'}</label>
                  <input id="asset-date" type="date" value={form.purchaseDate} onChange={e => setForm({ ...form, purchaseDate: e.target.value })} className={['input-field', inputClass].filter(Boolean).join(' ')} />
                </div>
              </div>
              <div>
                <label htmlFor="asset-method" className="block font-semibold text-[var(--text)] mb-1">Method</label>
                <select id="asset-method" value={form.method} onChange={e => setForm({ ...form, method: e.target.value as FixedAsset['depreciationMethod'] })} className={['input-field', inputClass].filter(Boolean).join(' ')}>
                  <option value="straight-line">Straight line (the same every month)</option>
                  <option value="declining-balance">Declining balance (more at the start)</option>
                </select>
              </div>
              {[
                { id: 'assetAccountId' as const, label: form.building ? 'Construction-in-progress account' : 'Asset account (optional)', options: assetAccounts },
                { id: 'expenseAccountId' as const, label: 'Depreciation expense account', options: expenseAccounts },
                { id: 'accumulatedAccountId' as const, label: 'Accumulated depreciation account', options: assetAccounts },
              ].map(field => (
                <div key={field.id}>
                  <label htmlFor={`asset-${field.id}`} className="block font-semibold text-[var(--text)] mb-1">{field.label}</label>
                  <select id={`asset-${field.id}`} value={form[field.id]} onChange={e => setForm({ ...form, [field.id]: e.target.value })} className={['input-field', inputClass].filter(Boolean).join(' ')}>
                    <option value="">Choose…</option>
                    {field.options.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} · ` : ''}{a.name}</option>)}
                  </select>
                </div>
              ))}
              <p className="text-xs text-[var(--muted)]">Record the purchase itself as a bill or a transaction to the asset account. Depreciation starts the month after it was bought.</p>
              <div className="pt-2 flex items-center justify-end gap-2">
                <button type="button" onClick={closeAddAsset} className="px-4 py-2 font-semibold text-[var(--text)] rounded-lg">Cancel</button>
                <button type="button" onClick={saveAsset} className="px-4 py-2 font-semibold rounded-lg bg-[var(--brass)] text-[var(--ink)] inline-flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5" aria-hidden="true" /> Save
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default function FixedAssetsViewScreen() {
  return <LinkedRecordBoundary types={['asset']}><FixedAssetsView /></LinkedRecordBoundary>;
}
