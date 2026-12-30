import React, { useRef, useState } from 'react';

import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { toast } from 'sonner';
import { runCommand, commandErrorMessage } from '../../../lib/runCommand';
import { addAssetCost } from '../../../lib/recordWrites';
import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { formatCurrency, formatDate, isAmountText, minorToMajor, parseAmountToCents } from '../../../lib/utils';
import type { ChartAccount, FixedAsset } from '../../../types';
import { assetsWords } from '../../../locales/areas/assets';
import { useArea } from '../../../locales/useArea';

/**
 * Construction in progress on the Fixed Asset Register (X-09). While an asset is being built:
 * "Add cost" records what it cost so far (post the bill itself to the construction-in-progress
 * account, as for any purchase), and "Place in service" asks the server to move the cost into the
 * asset account it belongs in and start depreciating it. Once placed, "Undo placing in service" works
 * until it is depreciated, sold in part or moved.
 */
const field = 'w-full p-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]';

export function ConstructionActions({ asset, accounts, workspaceId, today, currency }: { asset: FixedAsset; accounts: ChartAccount[]; workspaceId: string; today: string; currency: string }) {
  const t = useArea(assetsWords);
  const role = useCurrentRole();
  const canAddCost = role === 'owner' || role === 'accountant';
  const canWrite = ['owner', 'accountant', 'bookkeeper'].includes(role);
  const awaiting = asset.status === 'in_progress' && asset.awaitingService === true;
  const [mode, setMode] = useState<'' | 'cost' | 'service'>('');
  const defaultYears = asset.usefulLifeYears > 0 ? String(asset.usefulLifeYears) : '';
  const defaultSalvage = String(minorToMajor(asset.salvageValueCents || 0, currency));
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(today);
  const [accountId, setAccountId] = useState('');
  const [years, setYears] = useState(defaultYears);
  const [salvage, setSalvage] = useState(defaultSalvage);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const assetAccounts = accounts.filter(a => 
    !a.isArchived && String(a.type).toLowerCase() === 'asset'
    && (awaiting || a.id !== asset.assetAccountId)
    && !/accumulated/i.test(a.name));

  const dirty = mode === 'cost'
    ? Boolean(amount.trim() || note.trim() || date !== today)
    : mode === 'service'
      ? Boolean(accountId || date !== today || years !== defaultYears || salvage !== defaultSalvage)
      : false;
  const guardedClose = useGuardedClose(
    dirty,
    mode === 'cost' ? t('constructionActions.costAddition') : t('constructionActions.assetPlacement'),
    () => setMode(''),
    mode !== '',
  );
  const closeDialog = () => { if (busy || pending.current) return; guardedClose(); };
  const { dialogProps, titleId } = useDialog(closeDialog, mode !== '');

  const open = (next: 'cost' | 'service') => {
    setAmount('');
    setNote('');
    setDate(today);
    setAccountId(next === 'service' && awaiting ? (asset.assetAccountId || '') : '');
    setYears(defaultYears);
    setSalvage(defaultSalvage);
    setMode(next);
  };
  const sameBooks = (books: string | null) => useAuthStore.getState().currentWorkspaceId === books;

  const addCost = async () => {
    if (!canAddCost || busy || pending.current) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today || (asset.purchaseDate && date < asset.purchaseDate.slice(0, 10))) {
      toast.error(t('constructionActions.chooseDay'));
      return;
    }
    const cents = isAmountText(amount, { complete: true }) ? parseAmountToCents(amount, { currency }) : 0;
    if (!(cents > 0)) { toast.error(t('constructionActions.enterWhatCost')); return; }
    const books = useAuthStore.getState().currentWorkspaceId;
    pending.current = true;
    setBusy(true);
    try {
      // `asset.costaddition` appends the one cost and derives the new basis from the list it reads, so the two
      // cannot disagree; the screen mirrors the answer into the store
      const { purchasePriceCents } = await addAssetCost(workspaceId, asset, {
        date, amountCents: cents, ...(note.trim() ? { note: note.trim().slice(0, 120) } : {}),
      });
      if (!sameBooks(books)) return;
      const costAdditions = [...(asset.costAdditions || []), { date, amountCents: cents, ...(note.trim() ? { note: note.trim().slice(0, 120) } : {}) }];
      useLedgerStore.setState(state => ({ assets: state.assets.map(a => (a.id === asset.id ? { ...a, purchasePriceCents, costAdditions } : a)) }));
      toast.success(t('constructionActions.added', { amount: formatCurrency(cents, currency), name: asset.name }));
      setMode('');
    } catch (err) {
      toast.error(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  // the address lives here, not in the screen: `runCommand` adds the token and reports the server's
  // own refusal instead of a generic message
  const call = async (method: 'POST' | 'DELETE', body?: unknown) =>
    runCommand<{ description?: string }>({
      path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(asset.id)}/in-service`,
      method,
      ...(body ? { body } : {}),
    });

  const placeInService = async () => {
    if (!canWrite || busy || pending.current) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today || (asset.purchaseDate && date < asset.purchaseDate.slice(0, 10))) {
      toast.error(t('constructionActions.chooseDay'));
      return;
    }
    const chosenAccountId = awaiting ? (asset.assetAccountId || '') : accountId;
    if (!chosenAccountId) { toast.error(t('constructionActions.chooseAssetAccount')); return; }
    const yearsNumber = years.trim() === '' ? 0 : Number(years);
    if (!(Number.isFinite(yearsNumber) && yearsNumber >= 0 && yearsNumber <= 100)) { toast.error(t('fixedAssetsView.usefulLifeMustBeBetween')); return; }
    if (salvage.trim() && !isAmountText(salvage, { complete: true })) { toast.error(t('constructionActions.enterSalvageValueAsAmount')); return; }
    const salvageCents = salvage.trim() ? (parseAmountToCents(salvage, { currency }) || 0) : 0;
    if (salvageCents < 0 || salvageCents > (asset.purchasePriceCents || 0)) { toast.error(t('constructionActions.salvageTooHigh')); return; }
    const books = useAuthStore.getState().currentWorkspaceId;
    pending.current = true;
    setBusy(true);
    try {
      const data = await call('POST', { date, assetAccountId: chosenAccountId, usefulLifeYears: yearsNumber, salvageValueCents: salvageCents });
      if (!sameBooks(books)) return;
      toast.success(data.description || t('constructionActions.service', { name: asset.name }));
      setMode('');
    } catch (err) {
      toast.error(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const undo = async () => {
    if (!canWrite || busy || pending.current) return;
    const books = useAuthStore.getState().currentWorkspaceId;
    pending.current = true;
    setBusy(true);
    try {
      await call('DELETE');
      if (!sameBooks(books)) return;
      toast.success(t('constructionActions.beingBuiltAgain', { name: asset.name }));
    } catch (err) {
      toast.error(commandErrorMessage(err, uiLanguageNow()));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  if (asset.status === 'active' && asset.placedInService) {
    const undoable = !(asset.accumulatedDepreciationCents || 0) && !asset.depreciatedThrough;
    return undoable && canWrite ? (
      <button type="button" disabled={busy} aria-busy={busy} onClick={() => void undo()} className="btn-quiet block ml-auto mt-1 px-2 text-xs font-semibold link-affordance">
        {busy ? t('fixedAssetsView.undoing') : t('constructionActions.undoPlacingService')}<span className="sr-only"> {asset.name}</span>
      </button>
    ) : null;
  }
  if (asset.status !== 'in_progress') return null;

  return (
    <>
      {canAddCost && !awaiting && (
        <button type="button" onClick={() => open('cost')} className="btn-quiet block ml-auto px-2 text-xs font-semibold text-[var(--brass-text)] hover:text-[var(--brass-text)] link-affordance">
          {t('constructionActions.addCost')}<span className="sr-only"> {t('constructionActions.to', { name: asset.name })}</span>
        </button>
      )}
      {canWrite && (
        <button type="button" onClick={() => open('service')} className="btn-quiet block ml-auto mt-1 px-2 text-xs font-semibold text-[var(--brass-text)] hover:text-[var(--brass-text)] link-affordance">
          {t('constructionActions.placeService')}<span className="sr-only"> {asset.name}</span>
        </button>
      )}
      {mode && (
        <div {...dialogProps} className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4 text-left">
          <div className="bg-[var(--surface)] rounded-xl shadow-xl max-w-md w-full border border-[var(--line)] p-5 space-y-3 text-xs whitespace-normal">
            <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{mode === 'cost' ? t('constructionActions.addCost2', { name: asset.name }) : t('constructionActions.placeService2', { name: asset.name })}</h2>
            <div>
              <label htmlFor={`cip-date-${asset.id}`} className="block font-semibold text-[var(--text)] mb-1">{mode === 'cost' ? t('constructionActions.day') : t('constructionActions.readyUse')}</label>
              <input id={`cip-date-${asset.id}`} type="date" value={date} max={today} onChange={e => setDate(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
            </div>
            {mode === 'cost' ? (
              <>
                <div>
                  <label htmlFor={`cip-amount-${asset.id}`} className="block font-semibold text-[var(--text)] mb-1">{t('constructionActions.amount')}</label>
                  <div className="flex items-center gap-1">
                    <input id={`cip-amount-${asset.id}`} inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} className={`input-field ${field} font-mono`} />
                    <span className="text-xs text-[var(--muted)]">{currency}</span>
                  </div>
                </div>
                <div>
                  <label htmlFor={`cip-note-${asset.id}`} className="block font-semibold text-[var(--text)] mb-1">{t('constructionActions.whatOptional')}</label>
                  <input id={`cip-note-${asset.id}`} value={note} maxLength={120} onChange={e => setNote(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
                </div>
                <p className="text-[var(--muted)]">{t('constructionActions.postBillItselfConstructionProgress')}</p>
              </>
            ) : (
              <>
                <div>
                  <label htmlFor={`cip-account-${asset.id}`} className="block font-semibold text-[var(--text)] mb-1">{t('constructionActions.assetAccountBelongs')}</label>
                  {awaiting ? (
                    <>
                      <select id={`cip-account-${asset.id}`} value={accountId} disabled className={['input-field', field].filter(Boolean).join(' ')}>
                        {assetAccounts.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} · ` : ''}{a.name}</option>)}
                      </select>
                      <p className="mt-1 text-[var(--muted)]">{t('constructionActions.costStaysAccount', { account: assetAccounts.find(a => a.id === asset.assetAccountId)?.name || asset.assetAccountId || '' })}</p>
                    </>
                  ) : (
                    <select id={`cip-account-${asset.id}`} value={accountId} onChange={e => setAccountId(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
                      <option value="">{t('constructionActions.choose')}</option>
                      {assetAccounts.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} · ` : ''}{a.name}</option>)}
                    </select>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor={`cip-years-${asset.id}`} className="block font-semibold text-[var(--text)] mb-1">{t('constructionActions.usefulLifeYears')}</label>
                    <input id={`cip-years-${asset.id}`} type="number" min="0" step="0.5" value={years} onChange={e => setYears(e.target.value)} placeholder={t('constructionActions.leaveBlankNoDepreciation')} className={['input-field', field].filter(Boolean).join(' ')} />
                    <p className="mt-1 text-[var(--muted)]">{t('constructionActions.leaveBlankNoDepreciation')}</p>
                  </div>
                  <div>
                    <label htmlFor={`cip-salvage-${asset.id}`} className="block font-semibold text-[var(--text)] mb-1">{t('constructionActions.valueEnd')}</label>
                    <div className="flex items-center gap-1">
                      <input id={`cip-salvage-${asset.id}`} inputMode="decimal" value={salvage} onChange={e => setSalvage(e.target.value)} className={`input-field ${field} font-mono`} />
                      <span className="text-xs text-[var(--muted)]">{currency}</span>
                    </div>
                  </div>
                </div>
                <p role="status" className="text-[var(--text)] bg-[var(--ink)] border border-[var(--line)] rounded-lg p-3">
                  {t(date ? 'constructionActions.movesOutConstructionProgressDepreciation' : 'constructionActions.movesOutConstructionProgressDay', { amount: formatCurrency(asset.purchasePriceCents || 0, currency), date: formatDate(date) })}
                </p>
              </>
            )}
            <div className="flex justify-end gap-3">
              <button type="button" disabled={busy} aria-busy={false} onClick={closeDialog} className="btn-quiet">{t('constructionActions.cancel')}</button>
              <button type="button" disabled={busy || (mode === 'service' && !(awaiting ? asset.assetAccountId : accountId))} aria-busy={busy} onClick={() => void (mode === 'cost' ? addCost() : placeInService())} className="btn-primary font-semibold">
                {busy
                  ? (mode === 'cost' ? t('constructionActions.addingCost') : t('constructionActions.placingService'))
                  : (mode === 'cost' ? t('constructionActions.add') : t('constructionActions.placeService'))}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
