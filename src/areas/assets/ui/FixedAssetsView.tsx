import { LinkedRecordBoundary } from '../../../components/common/LinkedRecordPage';

import { TanStackDataGrid } from '../../../components/ui/TanStackDataGrid';
import { AssetInlineDetails } from './AssetInlineDetails';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import React, { useMemo, useRef, useState } from 'react';
import { Building, Check, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import type { ChartAccount, FixedAsset } from '../../../types';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useEntityOperations } from '../../../hooks/useEntityOperations';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { runCommand, commandErrorMessage } from '../../../lib/runCommand';
import { depreciationThrough } from '../domain/depreciationEngine';
import { formatCurrency, formatDate, formatDecimal, formatTzDate, isAmountText, parseAmountToCents } from '../../../lib/utils';
import { addDaysYMD, addMonthsYMD } from '../../../lib/calendarDate';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import DisposeAssetDialog from './DisposeAssetDialog';
import { EmptyState } from '../../../components/ui/EmptyState';
import { LoadingState } from '../../../components/ui/LoadingState';
import { ScreenDataNotice } from '../../../components/ui/ScreenDataNotice';
import { useScreenDataHealth } from '../../../hooks/useScreenDataHealth';
import TransferAssetDialog from './TransferAssetDialog';
import AssetLabels from './AssetLabels';
import { assetMatches, missingTags } from '../domain/assetTags';
import { ASSET_REGISTER_HEADERS, assetRegisterRows } from '../reads/assetRegisterExport';
import { downloadCsv } from '../../../lib/csvExport';
import { ConstructionActions } from './ConstructionActions';
import DepreciationScheduleTable from './DepreciationScheduleTable';
import { assetCandidates } from '../domain/assetFromBill';
import { ensureDimensionNodesInMap } from '../../../lib/dimensionNodeActions';
import { LineLabels } from '../../../components/common/LineLabels';
import { assetsWords } from '../../../locales/areas/assets';
import { useArea } from '../../../locales/useArea';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { openBooksCurrency } from '../../../lib/currencyMinorUnits';
import { resolveAccountRole } from '../../../lib/accountUtils';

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

function monthHasEnded(month: string, today: string): boolean {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return false;
  const end = addDaysYMD(addMonthsYMD(`${month}-01`, 1), -1);
  return end <= today;
}

const byName = (pattern: RegExp, type: string) => (a: ChartAccount) => pattern.test(a.name) && String(a.type).toLowerCase() === type;

export const FixedAssetsView: React.FC = () => {
  const words = useArea(assetsWords);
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
  const runningRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [isAdding, setIsAdding] = useState(false);
  // X-03: the asset being sold or scrapped, and the one whose disposal is being undone
  const [disposing, setDisposing] = useState<FixedAsset | null>(null);
  const [moving, setMoving] = useState<FixedAsset | null>(null);
  const [undoing, setUndoing] = useState('');
  // X-02: the asset whose depreciation schedule is open
  const [scheduleOf, setScheduleOf] = useState('');
  const [form, setForm] = useState(() => ({
    name: '', cost: '', salvage: '0', months: '60', purchaseDate: today, method: 'straight-line' as FixedAsset['depreciationMethod'],
    assetAccountId: '', paymentAccountId: '', expenseAccountId: '', accumulatedAccountId: '',
    /** X-01: the bill line it comes from ("billId#line"), if picked */
    source: '',
    /** X-09: still being built (construction in progress) */
    building: false,
    labels: {} as Record<string, string>,
  }));
  const [baseForm, setBaseForm] = useState(form);
  const addAssetDirty = JSON.stringify(form) !== JSON.stringify(baseForm);
  const closeAddAsset = useGuardedClose(addAssetDirty, words('fixedAssetsView.fixedAsset'), () => {
    setIsAdding(false);
    setForm(baseForm);
  }, isAdding);
  const requestCloseAddAsset = () => { if (saving || savingRef.current) return; closeAddAsset(); };
  const { dialogProps: addAssetDialogProps, titleId: addAssetTitleId } = useDialog(requestCloseAddAsset, isAdding);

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
      if (failed === 0) toast.success(saved === 1 ? words('fixedAssetsView.1AssetTagged') : words('fixedAssetsView.assetsTagged', { saved }));
      else toast.error(words('fixedAssetsView.assetsTaggedNotSavedSee', { saved, count: untagged.length, failed }));
    } finally {
      setTagging(false);
    }
  };
  const chart = useMemo(() => (accounts || []).filter(a => !a.isArchived), [accounts]);
  const assetAccounts = chart.filter(a => String(a.type).toLowerCase() === 'asset');
  const expenseAccounts = chart.filter(a => ['expense', 'cost_of_goods'].includes(String(a.type).toLowerCase()));
  const moneyAccounts = useMemo(() => chart.filter(a => resolveAccountRole(a) === 'cash'
    || String(a.type).toLowerCase() === 'equity'
    || /owner.*(contribution|capital|equity)|opening balance equity/i.test(a.name || '')), [chart]);
  const fromBills = useMemo(() => assetCandidates(bills || [], chart, list, workspace?.currency || openBooksCurrency(), workspace), [bills, chart, list, workspace]);
  const pickBillLine = (key: string) => {
    const c = fromBills.find(x => `${x.billId}#${x.line}` === key);
    if (!c) { setForm(f => ({ ...f, source: '' })); return; }
    setForm(f => ({ ...f, source: key, name: c.name, cost: formatDecimal(c.costCents, workspace?.currency || openBooksCurrency()), purchaseDate: c.date || f.purchaseDate, assetAccountId: c.accountId, labels: c.dimensions || {} }));
  };

  const totals = useMemo(() => {
    // what is still owned: sold or scrapped assets are off the books
    const owned = list.filter(a => a.status !== 'disposed');
    const cost = owned.reduce((s, a) => s + (a.purchasePriceCents || 0), 0);
    const accumulated = owned.reduce((s, a) => s + (a.accumulatedDepreciationCents || 0), 0);
    return { cost, accumulated, book: cost - accumulated };
  }, [list]);
  const dueForRun = list.filter(a => a.status !== 'disposed' && depreciationThrough(a, runMonth) > (a.accumulatedDepreciationCents || 0));
  const directForm = !form.building && !form.source;

  const undoDisposal = async (asset: FixedAsset) => {
    if (!workspace?.id || undoing === asset.id) return;
    const books = useAuthStore.getState().currentWorkspaceId;
    const sameBooks = () => useAuthStore.getState().currentWorkspaceId === books;
    setUndoing(asset.id);
    try {
      await runCommand({
        path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/assets/${encodeURIComponent(asset.id)}/disposal`,
        method: 'DELETE',
      });
      if (sameBooks()) toast.success(words('fixedAssetsView.backBooksItsDisposalEntry', { name: asset.name }));
    } catch (err) {
      if (sameBooks()) toast.error(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      setUndoing('');
    }
  };

  // X-05: undo the latest move
  const undoMove = async (asset: FixedAsset) => {
    if (!workspace?.id || undoing === asset.id) return;
    const books = useAuthStore.getState().currentWorkspaceId;
    const sameBooks = () => useAuthStore.getState().currentWorkspaceId === books;
    setUndoing(asset.id);
    try {
      await runCommand({
        path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/assets/${encodeURIComponent(asset.id)}/transfer`,
        method: 'DELETE',
      });
      if (sameBooks()) toast.success(words('fixedAssetsView.backWhereWas', { name: asset.name }));
    } catch (err) {
      if (sameBooks()) toast.error(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      setUndoing('');
    }
  };

  const openForm = () => {
    const directPayment = moneyAccounts.find(a => resolveAccountRole(a) === 'cash')?.id || moneyAccounts[0]?.id || '';
    const next = {
      name: '',
      cost: '',
      salvage: '0',
      months: '60',
      purchaseDate: today,
      method: 'straight-line' as FixedAsset['depreciationMethod'],
      assetAccountId: '',
      paymentAccountId: directPayment,
      expenseAccountId: form.expenseAccountId || expenseAccounts.find(byName(/depreciation/i, 'expense'))?.id || '',
      accumulatedAccountId: form.accumulatedAccountId || assetAccounts.find(byName(/accumulated depreciation/i, 'asset'))?.id || '',
      source: '',
      building: false,
      labels: {},
    };
    setForm(next);
    setBaseForm(next);
    setIsAdding(true);
  };

  const saveAsset = async () => {
    if (savingRef.current) return;
    if (!isAmountText(form.cost, { complete: true })) return toast.error(words('fixedAssetsView.enterAssetNameItsCost'));
    if (form.salvage.trim() && !isAmountText(form.salvage, { complete: true })) return toast.error(words('fixedAssetsView.salvageValueMustBeBetween'));
    // MU-01: typed in the workspace currency, so its own minor units (¥ whole, KWD three decimals)
    const cost = parseAmountToCents(form.cost, { currency: workspace?.currency || openBooksCurrency() });
    const salvage = parseAmountToCents(form.salvage, { currency: workspace?.currency || openBooksCurrency() });
    const months = Number(form.months);
    if (!form.name.trim() || cost <= 0) return toast.error(words('fixedAssetsView.enterAssetNameItsCost'));
    if (salvage < 0 || salvage > cost) return toast.error(words('fixedAssetsView.salvageValueMustBeBetween'));
    if (!Number.isInteger(months) || months < 1 || months > 1200) return toast.error(words('fixedAssetsView.usefulLifeMonthsBetween'));
    if (form.building && !form.assetAccountId) return toast.error(words('fixedAssetsView.chooseConstructionProgressAccountIts'));
    const direct = !form.building && !form.source;
    if (direct && !form.assetAccountId) return toast.error(words('fixedAssetsView.chooseAssetAccountIts'));
    if (direct && !form.paymentAccountId) return toast.error(words('fixedAssetsView.choosePaidFrom'));
    savingRef.current = true;
    setSaving(true);
    const books = useAuthStore.getState().currentWorkspaceId;
    try {
      const labels = await ensureDimensionNodesInMap(form.labels);
      if (direct) {
        if (!workspace?.id) return;
        const data = await runCommand<{ assetId?: string; asset?: FixedAsset }>({
          path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/assets`,
          method: 'POST',
          body: {
            name: form.name.trim(),
            purchaseDate: form.purchaseDate,
            assetAccountId: form.assetAccountId,
            paymentAccountId: form.paymentAccountId,
            costCents: cost,
            usefulLifeMonths: months,
            salvageValueCents: salvage,
            depreciationMethod: form.method,
            ...(form.expenseAccountId ? { expenseAccountId: form.expenseAccountId } : {}),
            ...(form.accumulatedAccountId ? { accumulatedAccountId: form.accumulatedAccountId } : {}),
            ...(labels && Object.keys(labels).length ? { dimensions: labels } : {}),
          },
        });
        if (data.asset) useLedgerStore.setState(state => ({ assets: [...(state.assets || []), data.asset as FixedAsset] }));
        if (useAuthStore.getState().currentWorkspaceId === books) {
          toast.success(words('fixedAssetsView.addedPosted', { name: form.name.trim() }));
          setIsAdding(false);
          setForm(f => ({ ...f, name: '', cost: '', salvage: '0', source: '', building: false, labels: {} }));
        }
        return;
      }
      const asset: Omit<FixedAsset, 'id' | 'uid' | 'workspaceId' | 'createdAt'> = {
        name: form.name.trim(),
        purchaseDate: form.purchaseDate,
        purchasePriceCents: cost,
        salvageValueCents: salvage,
        usefulLifeYears: months / 12,
        depreciationMethod: form.method,
        accumulatedDepreciationCents: 0,
        status: form.building ? 'in_progress' : 'active',
        ...(form.assetAccountId ? { assetAccountId: form.assetAccountId } : {}),
        ...(form.expenseAccountId ? { expenseAccountId: form.expenseAccountId } : {}),
        ...(form.accumulatedAccountId ? { accumulatedAccountId: form.accumulatedAccountId } : {}),
        ...(form.source ? { sourceBillId: form.source.split('#')[0], sourceBillLine: Number(form.source.split('#')[1]) } : {}),
        ...(labels && Object.keys(labels).length ? { dimensions: labels } : {}),
      };
      const added = await addEntity('assets', asset, words('fixedAssetsView.addedRegister', { name: asset.name }));
      if (added && useAuthStore.getState().currentWorkspaceId === books) {
        setIsAdding(false);
        setForm(f => ({ ...f, name: '', cost: '', salvage: '0', source: '', building: false, labels: {} }));
      }
    } catch (err) {
      if (direct && useAuthStore.getState().currentWorkspaceId === books) toast.error(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const runDepreciation = async () => {
    if (!workspace?.id || runningRef.current || !monthHasEnded(runMonth, today)) return;
    const books = useAuthStore.getState().currentWorkspaceId;
    const sameBooks = () => useAuthStore.getState().currentWorkspaceId === books;
    runningRef.current = true;
    setRunning(true);
    try {
      const data = await runCommand<{ assets?: number; totalCents?: number }>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/periods/${runMonth}/depreciation`,
        method: 'POST',
        body: {},
      });
      if (sameBooks()) toast.success(data.assets
        ? words(data.assets === 1 ? 'fixedAssetsView.postedDepreciation1Asset' : 'fixedAssetsView.postedDepreciationAssets', { amount: formatCurrency(data.totalCents, bookCurrency), runMonth, assets: data.assets })
        : words('fixedAssetsView.nothingPostEverythingUpDate', { runMonth }));
    } catch (err) {
      if (sameBooks()) toast.error(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  };

  return (
    <div className="w-full min-w-0 space-y-6 max-w-6xl mx-auto p-4 sm:p-6" id="fixed-assets-view">
      <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message} onRetry={dataHealth.retry} what={words('fixedAssetsView.register')} />
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[var(--line)] pb-5">
        <div>
          <h1 className="text-xl font-bold text-[var(--text)] flex items-center gap-2">
            <Building className="w-5 h-5" aria-hidden="true" /> {words('fixedAssetsView.fixedAssetRegister')}
          </h1>
          <p className="text-sm text-[var(--muted)] mt-1">{words('fixedAssetsView.equipmentVehiclesOtherLongLived')}</p>
        </div>
        {canWrite && (
          <div className="flex items-end gap-2 flex-wrap">
            <div>
              <label htmlFor="dep-month" className="block text-xs font-semibold text-[var(--muted)] mb-1">{words('fixedAssetsView.depreciationMonth')}</label>
              <input id="dep-month" type="month" value={runMonth} onChange={e => e.target.value && setRunMonth(e.target.value)} className={['input-field', inputClass].filter(Boolean).join(' ')} />
            </div>
            <button type="button" onClick={() => void runDepreciation()} disabled={running || dueForRun.length === 0 || !monthHasEnded(runMonth, today)} aria-busy={running}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--brass)] text-[var(--ink)] disabled:opacity-50"
              title={!monthHasEnded(runMonth, today) ? words('fixedAssetsView.monthNotEnded') : dueForRun.length === 0 ? words('fixedAssetsView.nothingDepreciateMonth') : undefined}>
              {running ? words('disposeAssetDialog.posting') : words('fixedAssetsView.postDepreciation', { value: dueForRun.length ? ` (${dueForRun.length})` : '' })}
            </button>
            <button type="button" onClick={openForm} className="px-4 py-2 text-sm font-semibold rounded-lg border border-[var(--line)] text-[var(--text)] inline-flex items-center gap-1.5">
              <Plus className="w-4 h-4" aria-hidden="true" /> {words('fixedAssetsView.addAsset')}
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {[
          { label: words('fixedAssetsView.cost'), value: totals.cost, note: list.length === 1 ? words('fixedAssetsView.1Asset') : words('fixedAssetsView.assets', { count: list.length }) },
          { label: words('fixedAssetsView.accumulatedDepreciation'), value: totals.accumulated, note: words('fixedAssetsView.postedSoFar') },
          { label: words('depreciationScheduleTable.bookValue'), value: totals.book, note: words('fixedAssetsView.costLessDepreciation') },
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
          <label className="text-xs font-semibold text-[var(--muted)]">{words('fixedAssetsView.findNameTagPlaceScanned')}
            <input type="search" value={find} onChange={e => setFind(e.target.value)} className={`input-field ${inputClass} block`} />
          </label>
          {canWrite && untagged.length > 0 && (
            <button type="button" disabled={tagging} aria-busy={tagging} onClick={() => void giveTags()} className="px-3 py-2 text-xs font-semibold rounded-lg border border-[var(--line)] text-[var(--text)] disabled:opacity-50">{tagging ? words('fixedAssetsView.tagging') : words('fixedAssetsView.giveTags', { count: untagged.length })}</button>
          )}
          <button type="button" onClick={() => setLabels(true)} className="px-3 py-2 text-xs font-semibold rounded-lg border border-[var(--line)] text-[var(--text)]">{words('fixedAssetsView.printLabels')}</button>
          {/* BD-08: the whole register as a spreadsheet */}
          <button type="button" onClick={() => downloadCsv(`fixed-asset-register-${today}.csv`, ASSET_REGISTER_HEADERS, assetRegisterRows(list, chart))} className="px-3 py-2 text-xs font-semibold rounded-lg border border-[var(--line)] text-[var(--text)]">{words('fixedAssetsView.exportRegister')}</button>
        </div>
      )}
      {labels && <AssetLabels assets={shown} company={workspace?.name || ''} onClose={() => setLabels(false)} />}

      {list.length === 0 ? (
        // a register the session already knows is empty gets the words; still arriving gets the spinner
        loading ? <LoadingState what={words('fixedAssetsView.assets2')} /> : (
          <EmptyState
            title={words('fixedAssetsView.noFixedAssetsYet')}
            description={words('fixedAssetsView.equipmentVehiclesComputersBusinessBought')}
            actionLabel={canWrite ? words('fixedAssetsView.addYourFirstAsset') : undefined}
            onAction={canWrite ? openForm : undefined}
          />
        )
      ) : (
        <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] overflow-x-auto">
          <TanStackDataGrid
caption={words('fixedAssetsView.fixedAssets')}
data={shown}
getRowId={asset => asset.id}
columnScope="fixed-assets"
columnLabel={words('fixedAssetsView.fixedAssets')}
rowHeaderColumn="asset"
hidePaginationOnSinglePage
renderDetail={asset => (scheduleOf === asset.id && (<DepreciationScheduleTable asset={asset} currency={workspace?.currency || openBooksCurrency()} />))}
columns={[
{ id: 'asset', header: words('fixedAssetsView.asset'), accessorFn: asset => asset.name, cell: ({ row: { original: asset } }) => (<><AssetInlineDetails asset={asset} currency={workspace?.currency || openBooksCurrency()} />
                    <div className="text-xs text-[var(--muted)] font-normal">                    {asset.status === 'in_progress' ? (asset.awaitingService ? words('fixedAssetsView.notInServiceYet') : words('fixedAssetsView.beingBuiltConstructionProgress')) : asset.depreciationMethod === 'declining-balance' ? words('fixedAssetsView.decliningBalance') : words('fixedAssetsView.straightLine')}{asset.status === 'disposed' ? ` ${words('fixedAssetsView.disposed')}` : ''}</div>
                    {asset.placedInService && <div className="text-xs text-[var(--muted)] font-normal">{asset.fundedDirect ? words('fixedAssetsView.serviceSince', { date: formatDate(asset.placedInService.date) }) : words('fixedAssetsView.serviceSinceBuildingStarted', { date: formatDate(asset.placedInService.date), date2: formatDate(asset.placedInService.startedOn) })}</div>}
                    {(asset.transfers || []).slice(-1).map(m => (
                      <div key={`${m.date}-${m.description}`} className="text-xs text-[var(--muted)] font-normal">{words('fixedAssetsView.on', { description: m.description, date: formatDate(m.date) })}</div>
                    ))}
                    {(asset.partialDisposals || []).map(p => (
                      <div key={p.transactionId} className="text-xs text-[var(--muted)] font-normal">
                        {words(p.proceedsCents > 0 ? 'fixedAssetsView.sold' : 'fixedAssetsView.scrapped', { percent: p.percent, date: formatDate(p.date) })}{p.gainLossCents ? ` · ${words(p.gainLossCents > 0 ? 'fixedAssetsView.gain' : 'fixedAssetsView.loss')} ${formatCurrency(Math.abs(p.gainLossCents), bookCurrency)}` : ''}
                      </div>
                    ))}
                    <button type="button" aria-expanded={scheduleOf === asset.id} onClick={() => setScheduleOf(scheduleOf === asset.id ? '' : asset.id)}
                      className="mt-1 text-xs font-semibold text-[var(--brass-text)] link-affordance">
                      {scheduleOf === asset.id ? words('fixedAssetsView.hideSchedule') : words('fixedAssetsView.schedule')}<span className="sr-only"> {words('fixedAssetsView.of', { name: asset.name })}</span>
                    </button></>) },
{ id: 'bought', header: words('fixedAssetsView.bought'), accessorFn: asset => asset.purchaseDate, cell: ({ row: { original: asset } }) => (formatDate(asset.purchaseDate)) },
{ id: 'cost', header: words('fixedAssetsView.cost'), accessorFn: asset => asset.purchasePriceCents, cell: ({ row: { original: asset } }) => (<div className="text-end tabular-nums">{formatCurrency(asset.purchasePriceCents, bookCurrency)}</div>) },
{ id: 'life', header: words('fixedAssetsView.life'), accessorFn: asset => asset.usefulLifeMonths ?? asset.usefulLifeYears, cell: ({ row: { original: asset } }) => (<div className="text-end tabular-nums">{asset.usefulLifeMonths ? words('fixedAssetsView.mo', { months: asset.usefulLifeMonths }) : asset.usefulLifeYears ? words('fixedAssetsView.yr', { usefulLifeYears: asset.usefulLifeYears }) : '—'}</div>) },
{ id: 'depreciated', header: words('fixedAssetsView.depreciated'), accessorFn: asset => asset.accumulatedDepreciationCents, cell: ({ row: { original: asset } }) => (<div className="text-end tabular-nums">{formatCurrency(asset.accumulatedDepreciationCents || 0, bookCurrency)}</div>) },
{ id: 'book-value', header: words('depreciationScheduleTable.bookValue'), accessorFn: asset => (asset.purchasePriceCents || 0) - (asset.accumulatedDepreciationCents || 0), enableSorting: false, cell: ({ row: { original: asset } }) => (<div className="text-end tabular-nums">{asset.status === 'disposed' ? '—' : formatCurrency((asset.purchasePriceCents || 0) - (asset.accumulatedDepreciationCents || 0), bookCurrency)}</div>) },
{ id: 'posted-through', header: words('fixedAssetsView.postedThrough'), accessorFn: asset => asset.depreciatedThrough, cell: ({ row: { original: asset } }) => (asset.status === 'disposed' && asset.disposedOn
                      ? <>{words((asset.disposalProceedsCents || 0) > 0 ? 'fixedAssetsView.sold2' : 'fixedAssetsView.scrapped2', { date: formatDate(asset.disposedOn) })}{asset.disposalGainLossCents ? ` · ${words(asset.disposalGainLossCents > 0 ? 'fixedAssetsView.gain' : 'fixedAssetsView.loss')} ${formatCurrency(Math.abs(asset.disposalGainLossCents), bookCurrency)}` : ''}</>
                      : asset.status === 'in_progress' ? words(asset.awaitingService ? 'fixedAssetsView.notInServiceYet' : 'fixedAssetsView.beingBuiltSince', { date: formatDate(asset.purchaseDate) }) : asset.depreciatedThrough || words('depreciationScheduleTable.notYet')) },
...(canWrite ? [{ id: 'actions', header: words('fixedAssetsView.actions'), enableSorting: false, cell: ({ row: { original: asset } }: { row: { original: FixedAsset } }) => (<div className="text-end tabular-nums">{<>{asset.status !== 'disposed' ? (
                        <button type="button" onClick={() => setDisposing(asset)} className="text-xs font-semibold text-[var(--brass-text)] link-affordance">
                          {words('fixedAssetsView.sellScrap')}<span className="sr-only"> {asset.name}</span>
                        </button>
                      ) : asset.disposalTransactionId ? (
                        <button type="button" disabled={undoing === asset.id} aria-busy={undoing === asset.id} onClick={() => void undoDisposal(asset)} className="text-xs font-semibold text-[var(--muted)] link-affordance disabled:opacity-50">
                          {undoing === asset.id ? words('fixedAssetsView.undoing') : words('fixedAssetsView.undoDisposal')}<span className="sr-only"> {words('fixedAssetsView.of', { name: asset.name })}</span>
                        </button>
                      ) : null}
                      {workspace && <ConstructionActions asset={asset} accounts={chart} workspaceId={workspace.id} today={today} currency={workspace.currency || openBooksCurrency()} />}
                      {asset.status !== 'disposed' && (
                        <button type="button" onClick={() => setMoving(asset)} className="block ml-auto mt-1 text-xs font-semibold text-[var(--brass-text)] link-affordance">
                          {words('fixedAssetsView.move')}<span className="sr-only"> {asset.name}</span>
                        </button>
                      )}
                      {asset.status !== 'disposed' && (asset.transfers || []).length > 0 && (
                        <button type="button" disabled={undoing === asset.id} aria-busy={undoing === asset.id} onClick={() => void undoMove(asset)} className="block ml-auto mt-1 text-xs font-semibold text-[var(--muted)] link-affordance disabled:opacity-50">
                          {undoing === asset.id ? words('fixedAssetsView.undoing') : words('fixedAssetsView.undoLastMove')}<span className="sr-only"> {words('fixedAssetsView.of', { name: asset.name })}</span>
                        </button>
                      )}
                      {asset.status !== 'disposed' && (asset.partialDisposals || []).length > 0 && (
                        <button type="button" disabled={undoing === asset.id} aria-busy={undoing === asset.id} onClick={() => void undoDisposal(asset)} className="block ml-auto mt-1 text-xs font-semibold text-[var(--muted)] link-affordance disabled:opacity-50">
                          {undoing === asset.id ? words('fixedAssetsView.undoing') : words('fixedAssetsView.undoLastPartSold')}<span className="sr-only"> {words('fixedAssetsView.of', { name: asset.name })}</span>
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
              <h2 id={addAssetTitleId} className="text-sm font-bold text-[var(--text)]">{words('fixedAssetsView.addFixedAsset')}</h2>
              <button type="button" disabled={saving} aria-busy={saving || undefined} onClick={requestCloseAddAsset} className="dialog-close p-1.5 text-[var(--muted)] rounded-md disabled:opacity-50" aria-label={words('assetLabels.close')}>
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              {fromBills.length > 0 && (
                <div>
                  <label htmlFor="asset-from-bill" className="block font-semibold text-[var(--text)] mb-1">{words('fixedAssetsView.fromBillOptional')}</label>
                  <select id="asset-from-bill" value={form.source} onChange={e => pickBillLine(e.target.value)} className={['input-field', inputClass].filter(Boolean).join(' ')}>
                    <option value="">{words('fixedAssetsView.notFromBill')}</option>
                    {fromBills.map(c => <option key={`${c.billId}#${c.line}`} value={`${c.billId}#${c.line}`}>{c.label}</option>)}
                  </select>
                </div>
              )}
              <label className="flex items-start gap-2 text-[var(--text)]">
                <input type="checkbox" className="mt-0.5" checked={form.building} onChange={e => setForm({ ...form, building: e.target.checked })} />
                <span>{words('fixedAssetsView.stillBeingBuiltConstructionProgress')}</span>
              </label>
              <div>
                <label htmlFor="asset-name" className="block font-semibold text-[var(--text)] mb-1">{words('fixedAssetsView.name')}</label>
                <input id="asset-name" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder={words('fixedAssetsView.eGDeliveryVan')} className={['input-field', inputClass].filter(Boolean).join(' ')} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="asset-cost" className="block font-semibold text-[var(--text)] mb-1">{words('fixedAssetsView.cost')}</label>
                  <div className="flex items-center gap-1">
                    <input id="asset-cost" inputMode="decimal" value={form.cost} onChange={e => setForm({ ...form, cost: e.target.value })} placeholder="4500.00" className={`input-field ${inputClass} font-mono`} />
                    <span className="text-xs text-[var(--muted)]">{workspace?.currency || bookCurrency}</span>
                  </div>
                </div>
                <div>
                  <label htmlFor="asset-salvage" className="block font-semibold text-[var(--text)] mb-1">{words('fixedAssetsView.valueEndSalvage')}</label>
                  <div className="flex items-center gap-1">
                    <input id="asset-salvage" inputMode="decimal" value={form.salvage} onChange={e => setForm({ ...form, salvage: e.target.value })} className={`input-field ${inputClass} font-mono`} />
                    <span className="text-xs text-[var(--muted)]">{workspace?.currency || bookCurrency}</span>
                  </div>
                </div>
                <div>
                  <label htmlFor="asset-months" className="block font-semibold text-[var(--text)] mb-1">{words('fixedAssetsView.usefulLifeMonths')}</label>
                  <input id="asset-months" type="number" min="1" step="1" value={form.months} onChange={e => setForm({ ...form, months: e.target.value })} className={['input-field', inputClass].filter(Boolean).join(' ')} />
                </div>
                <div>
                  <label htmlFor="asset-date" className="block font-semibold text-[var(--text)] mb-1">{form.building ? words('fixedAssetsView.buildingStarted') : words('fixedAssetsView.bought2')}</label>
                  <input id="asset-date" type="date" value={form.purchaseDate} onChange={e => setForm({ ...form, purchaseDate: e.target.value })} className={['input-field', inputClass].filter(Boolean).join(' ')} />
                </div>
              </div>
              <div>
                <label htmlFor="asset-method" className="block font-semibold text-[var(--text)] mb-1">{words('fixedAssetsView.method')}</label>
                <select id="asset-method" value={form.method} onChange={e => setForm({ ...form, method: e.target.value as FixedAsset['depreciationMethod'] })} className={['input-field', inputClass].filter(Boolean).join(' ')}>
                  <option value="straight-line">{words('fixedAssetsView.straightLineSameEveryMonth')}</option>
                  <option value="declining-balance">{words('fixedAssetsView.decliningBalanceMoreStart')}</option>
                </select>
              </div>
              {[
                { id: 'assetAccountId' as const, label: form.building ? words('fixedAssetsView.constructionProgressAccount') : form.source ? words('fixedAssetsView.assetAccountOptional') : words('fixedAssetsView.assetAccount'), options: assetAccounts },
                ...(directForm ? [{ id: 'paymentAccountId' as const, label: words('fixedAssetsView.paidFrom'), options: moneyAccounts }] : []),
                { id: 'expenseAccountId' as const, label: words('fixedAssetsView.depreciationExpenseAccount'), options: expenseAccounts },
                { id: 'accumulatedAccountId' as const, label: words('fixedAssetsView.accumulatedDepreciationAccount'), options: assetAccounts },
              ].map(field => (
                <div key={field.id}>
                  <label htmlFor={`asset-${field.id}`} className="block font-semibold text-[var(--text)] mb-1">{field.label}</label>
                  <select id={`asset-${field.id}`} value={form[field.id]} onChange={e => setForm({ ...form, [field.id]: e.target.value })} className={['input-field', inputClass].filter(Boolean).join(' ')}>
                    <option value="">{words('constructionActions.choose')}</option>
                    {field.options.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} · ` : ''}{a.name}</option>)}
                  </select>
                </div>
              ))}
              <LineLabels value={form.labels} onChange={labels => setForm(f => ({ ...f, labels }))} date={form.purchaseDate} />
              <p className="text-xs text-[var(--muted)]">{words(directForm ? 'fixedAssetsView.recordedBooksOneStep' : 'fixedAssetsView.recordPurchaseItselfAsBill')}</p>
              <div className="pt-2 flex items-center justify-end gap-2">
                <button type="button" disabled={saving} aria-busy={saving} onClick={requestCloseAddAsset} className="px-4 py-2 font-semibold text-[var(--text)] rounded-lg disabled:opacity-50">{words('constructionActions.cancel')}</button>
                <button type="button" disabled={saving} aria-busy={saving} onClick={() => void saveAsset()} className="px-4 py-2 font-semibold rounded-lg bg-[var(--brass)] text-[var(--ink)] inline-flex items-center gap-1.5 disabled:opacity-50">
                  <Check className="w-3.5 h-3.5" aria-hidden="true" /> {saving ? words('maintenanceLog.saving') : words('fixedAssetsView.save')}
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
