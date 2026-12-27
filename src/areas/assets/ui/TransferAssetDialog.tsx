import { useId, useMemo, useRef, useState } from 'react';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import { runCommand, commandErrorMessage } from '../../../lib/runCommand';
import { describeTransfer, labelsDiffer, transferLines } from '../domain/assetTransfer';
import { isStockMovesAccount } from '../../../lib/stockMoves';
import { ensureDimensionNodesInMap } from '../../../lib/dimensionNodeActions';
import { displayDimensionName, resolveDimensionLabel } from '../../../lib/dimensionUtils';
import { useAuthStore } from '../../../stores/useAuthStore';
import { LineLabels } from '../../../components/common/LineLabels';
import { formatCurrency, formatDate } from '../../../lib/utils';
import type { ChartAccount, FixedAsset } from '../../../types';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { addUse, rankStrings, todayKey, type Uses } from '../../../lib/suggestionRanking';
import { assetsWords } from '../../../locales/areas/assets';
import { useArea } from '../../../locales/useArea';
import { andList } from '../../../locales/andList';

/**
 * Move a fixed asset (X-05): the day, a new location, and if it changes class, the asset account
 * and the accumulated depreciation account it moves to, and the labels (branch, project…) it is kept
 * under from then on. Says what will be posted before asking the
 * server (a move of place only is not posted).
 */
interface Props {
  asset: FixedAsset;
  accounts: ChartAccount[];
  workspaceId: string;
  today: string;
  currency: string;
  onClose: () => void;
}

const field = 'w-full p-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]';
const label = (a: ChartAccount) => `${a.code ? `${a.code} · ` : ''}${a.name}`;

export default function TransferAssetDialog({ asset, accounts, workspaceId, today, currency, onClose }: Props) {
  const t = useArea(assetsWords);
  const assetSide = useMemo(() => accounts.filter(a => !a.isArchived && String(a.type).toLowerCase() === 'asset'), [accounts]);
  const byId = new Map(accounts.map(a => [a.id, a]));
  const accumulatedNow = asset.accumulatedAccountId || assetSide.find(a => /accumulated depreciation/i.test(a.name))?.id || '';
  const initialLocation = asset.location || '';
  const initialAssetAccountId = asset.assetAccountId || '';
  const [date, setDate] = useState(today);
  const [location, setLocation] = useState(initialLocation);
  // KBD-2: the workspace's locations and where other assets are, the busiest first
  const locationListId = useId();
  useLedgerCollections('assets');
  const nodes = useLedgerStore(st => st.dimensionNodes);
  const assets = useLedgerStore(st => st.assets);
  const locationChoices = useMemo(() => {
    const uses: Uses = new Map();
    for (const a of assets || []) if (a.id !== asset.id) addUse(uses, a.location, null, todayKey());
    const named = (nodes || []).filter(n => n.dimensionId === 'location').map(n => n.description || n.id);
    return rankStrings(named, uses).filter(l => l !== (asset.location || ''));
  }, [assets, nodes, asset.id, asset.location]);
  const [assetAccountId, setAssetAccountId] = useState(initialAssetAccountId);
  const [accumulatedAccountId, setAccumulatedAccountId] = useState(accumulatedNow);
  const [labels, setLabels] = useState<Record<string, string>>(asset.dimensions || {});
  const [betweenAccountId, setBetweenAccountId] = useState('');
  const [costIsThere, setCostIsThere] = useState(false);
  const axes = useAuthStore(s => s.getCurrentWorkspace()?.dimensions);
  const relabelled = labelsDiffer(labels, asset.dimensions);
  const labelWords = Object.entries(labels).filter(([, v]) => v.trim()).map(([axis, v]) => {
    const named = axes?.find(a => a.id.toLowerCase() === axis);
    return `${named ? displayDimensionName(named) : axis}: ${resolveDimensionLabel(nodes, axis, v)}`;
  }).join(', ');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const dirty = date !== today
    || location !== initialLocation
    || assetAccountId !== initialAssetAccountId
    || accumulatedAccountId !== accumulatedNow
    || relabelled;
  const guardedClose = useGuardedClose(dirty, t('transferAssetDialog.assetTransfer'), onClose, true);
  const requestClose = () => { if (saving || savingRef.current) return; guardedClose(); };
  const { dialogProps, titleId } = useDialog(requestClose, true);

  const ref = (id: string) => { const a = byId.get(id); return a ? { id: a.id, name: a.name } : undefined; };
  const change = {
    fromLocation: asset.location || '', toLocation: location.trim(),
    fromAsset: ref(asset.assetAccountId || ''), toAsset: ref(assetAccountId),
    fromAccumulated: ref(accumulatedNow), toAccumulated: ref(accumulatedAccountId),
    ...(relabelled ? { toLabels: labelWords } : {}),
  };
  const summary = describeTransfer(asset.name, change);
  const lines = transferLines(asset.purchasePriceCents || 0, asset.accumulatedDepreciationCents || 0,
    { asset: change.fromAsset, accumulated: change.fromAccumulated }, { asset: change.toAsset, accumulated: change.toAccumulated });
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date);
  const dateNotFuture = date <= today;
  const dateNotBeforePurchase = !asset.purchaseDate || date >= asset.purchaseDate.slice(0, 10);
  const toAssetId = assetAccountId || asset.assetAccountId || '';
  const toAccumulatedId = accumulatedAccountId || accumulatedNow;
  const sameAccounts = Boolean(toAssetId && toAccumulatedId && toAssetId === toAccumulatedId);
  const validation = !validDate ? t('transferAssetDialog.chooseDay')
    : !dateNotFuture ? t('transferAssetDialog.dateInFuture')
      : !dateNotBeforePurchase ? t('transferAssetDialog.dateBeforePurchase', { date: formatDate(asset.purchaseDate) })
        : sameAccounts ? t('transferAssetDialog.sameAccounts') : '';

  const submit = async () => {
    if (savingRef.current || validation) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const dimensions = relabelled ? (await ensureDimensionNodesInMap(labels)) || {} : undefined;
      const data = await runCommand<{ description?: string }>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(asset.id)}/transfer`,
        method: 'POST',
        body: {
          date,
          ...(change.toLocation !== change.fromLocation ? { location: change.toLocation } : {}),
          ...(assetAccountId && assetAccountId !== asset.assetAccountId ? { assetAccountId } : {}),
          ...(accumulatedAccountId && accumulatedAccountId !== accumulatedNow ? { accumulatedAccountId } : {}),
          ...(dimensions ? { dimensions, ...(betweenAccountId ? { betweenAccountId } : {}), ...(costIsThere ? { costIsThere } : {}) } : {}),
        },
      });
      toast.success(data.description || summary);
      onClose();
    } catch (err) {
      toast.error(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-md w-full border border-[var(--line)]">
        <div className="flex items-center justify-between p-5 border-b border-[var(--line)]">
          <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{t('transferAssetDialog.move', { name: asset.name })}</h2>
          <button type="button" onClick={requestClose} disabled={saving} aria-busy={saving || undefined} aria-label={t('assetLabels.close')} className="dialog-close p-1 rounded-lg text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-50">
            <X aria-hidden="true" className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="move-date" className="block font-semibold text-[var(--text)] mb-1">{t('transferAssetDialog.dayMoved')}</label>
              <input id="move-date" type="date" value={date} max={today} onChange={e => setDate(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
            </div>
            <div>
              <label htmlFor="move-location" className="block font-semibold text-[var(--text)] mb-1">{t('transferAssetDialog.location')}</label>
              <input id="move-location" list={locationListId} value={location} maxLength={120} onChange={e => setLocation(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
              <datalist id={locationListId}>{locationChoices.map(l => <option key={l} value={l} />)}</datalist>
            </div>
          </div>
          <div>
            <label htmlFor="move-asset-account" className="block font-semibold text-[var(--text)] mb-1">{t('transferAssetDialog.assetAccount')}</label>
            <select id="move-asset-account" value={assetAccountId} onChange={e => setAssetAccountId(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
              <option value="">{t('transferAssetDialog.notRecorded')}</option>
              {assetSide.map(a => <option key={a.id} value={a.id}>{label(a)}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="move-accumulated" className="block font-semibold text-[var(--text)] mb-1">{t('fixedAssetsView.accumulatedDepreciationAccount')}</label>
            <select id="move-accumulated" value={accumulatedAccountId} onChange={e => setAccumulatedAccountId(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
              <option value="">{t('transferAssetDialog.notRecorded')}</option>
              {assetSide.map(a => <option key={a.id} value={a.id}>{label(a)}</option>)}
            </select>
          </div>
          <LineLabels value={labels} onChange={setLabels} date={date} />
          {relabelled && (
            <>
              <label className="flex items-start gap-2 text-[var(--text)]">
                <input type="checkbox" className="mt-0.5" checked={costIsThere} onChange={e => setCostIsThere(e.target.checked)} />
                <span>{t('transferAssetDialog.costAlreadyUnderLabels')}</span>
              </label>
              <div>
                <label htmlFor="move-between" className="block font-semibold text-[var(--text)] mb-1">{t('transferAssetDialog.passesThrough')}</label>
                <select id="move-between" value={betweenAccountId} onChange={e => setBetweenAccountId(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
                  <option value="">{t('transferAssetDialog.passesThroughUsual')}</option>
                  {accounts.filter(isStockMovesAccount).map(a => <option key={a.id} value={a.id}>{label(a)}</option>)}
                </select>
              </div>
            </>
          )}
          <p role="status" className="text-[var(--text)] bg-[var(--ink)] border border-[var(--line)] rounded-lg p-3">
            {!summary ? t('transferAssetDialog.nothingChangesYet') : relabelled ? t('transferAssetDialog.postedLabels', { summary }) : t(lines.length ? 'transferAssetDialog.postedDay' : 'transferAssetDialog.nothingPostedOnlyPlaceChanges', { summary, filter: andList(lines.filter(l => l.amountCents > 0).map(l => t('transferAssetDialog.into', { amount: formatCurrency(l.amountCents, currency), accountName: l.accountName }))) })}
          </p>
          {validation && <p role="alert" className="text-[var(--neg)]">{validation}</p>}
          <div className="flex justify-end gap-3 pt-1">
            <button type="button" disabled={saving} aria-busy={saving} onClick={requestClose} className="px-4 py-2 text-sm rounded-lg text-[var(--text)] hover:bg-[var(--ink)] disabled:opacity-50">{t('constructionActions.cancel')}</button>
            <button type="button" disabled={saving || !summary || Boolean(validation)} aria-busy={saving} onClick={() => void submit()} className="px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--text)] text-[var(--ink)] disabled:opacity-100 disabled:cursor-not-allowed disabled:bg-[var(--surface)] disabled:text-[var(--muted)]">
              {saving ? t('transferAssetDialog.moving') : t('transferAssetDialog.move2')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
