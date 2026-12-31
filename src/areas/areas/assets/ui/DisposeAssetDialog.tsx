import { useMemo, useRef, useState } from 'react';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import { runCommand, commandErrorMessage } from '../../../lib/runCommand';
import { depreciationThrough } from '../domain/depreciationEngine';
import { disposalGainLoss, partialDisposalInput, portionOf, portionProblem, retainedCostAdditions } from '../domain/assetDisposal';
import { isCashAccount } from '../../../lib/txFilters';
import { formatCurrency, formatDate, isAmountText, parseAmountToCents } from '../../../lib/utils';
import type { ChartAccount, FixedAsset } from '../../../types';
import { assetsWords } from '../../../locales/areas/assets';
import { useArea } from '../../../locales/useArea';

/**
 * Sell or scrap a fixed asset (X-03): the date, what was received (nothing when scrapped), where the
 * money went and the account for the gain or loss. Shows the book value on that date (with the
 * depreciation still due through that month) and the gain or loss before anything is posted; the
 * server posts the one entry and marks the asset disposed. "Part of it" (X-04) sells or scraps a
 * share: only that share's cost and depreciation leave, and the rest stays on the register.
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

export default function DisposeAssetDialog({ asset, accounts, workspaceId, today, currency, onClose }: Props) {
  const t = useArea(assetsWords);
  const active = useMemo(() => accounts.filter(a => !a.isArchived), [accounts]);
  const assetSide = active.filter(a => String(a.type).toLowerCase() === 'asset');
  const moneyAccounts = [...assetSide].sort((a, b) => Number(isCashAccount(b)) - Number(isCashAccount(a)) || a.code.localeCompare(b.code));
  const gainLossAccounts = active.filter(a => ['expense', 'income', 'revenue', 'other_income', 'other_expense'].includes(String(a.type).toLowerCase()));
  const suggested = gainLossAccounts.find(a => /dispos|gain|loss/i.test(a.name));
  const defaultProceedsAccountId = moneyAccounts.find(isCashAccount)?.id || '';
  const defaultGainLossAccountId = suggested?.id || '';
  const [date, setDate] = useState(today);
  const [received, setReceived] = useState('0');
  const [proceedsAccountId, setProceedsAccountId] = useState(defaultProceedsAccountId);
  const [gainLossAccountId, setGainLossAccountId] = useState(defaultGainLossAccountId);
  const [assetAccountId, setAssetAccountId] = useState('');
  const [howMuch, setHowMuch] = useState<'all' | 'part'>('all');
  const [percentText, setPercentText] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const dirty = date !== today
    || received !== '0'
    || proceedsAccountId !== defaultProceedsAccountId
    || gainLossAccountId !== defaultGainLossAccountId
    || assetAccountId !== ''
    || howMuch !== 'all'
    || percentText !== '';
  const guardedClose = useGuardedClose(dirty, t('disposeAssetDialog.assetDisposal'), onClose, true);
  const requestClose = () => { if (saving || savingRef.current) return; guardedClose(); };
  const { dialogProps, titleId } = useDialog(requestClose, true);

  // a typo is not 'scrapped for nothing': the button stays off until the amount reads as one
  const receivedProblem = received.trim() !== '' && !isAmountText(received, { complete: true });
  const proceedsCents = receivedProblem ? 0 : parseAmountToCents(received, { currency }) || 0;
  const posted = asset.accumulatedDepreciationCents || 0;
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date);
  const depreciation = validDate ? Math.max(posted, depreciationThrough(asset, date.slice(0, 7))) : posted;
  const percent = Number(percentText);
  const partProblem = howMuch === 'part' ? (percentText.trim() ? portionProblem(percent) : t('disposeAssetDialog.enterShareSoldScrapped')) : null;
  const share = howMuch === 'part' && !partProblem ? portionOf(asset, percent) : null;
  const remaining = share && validDate ? Math.min(depreciation, depreciationThrough({ ...asset, purchasePriceCents: share.remainingCostCents, salvageValueCents: share.remainingSalvageCents, costAdditions: retainedCostAdditions(asset.costAdditions, percent) }, date.slice(0, 7))) : 0;
  const shareCost = share ? share.costPartCents : asset.purchasePriceCents || 0;
  const shareDepreciation = share ? depreciation - remaining : depreciation;
  const book = shareCost - shareDepreciation;
  const gainLoss = share
    ? disposalGainLoss(partialDisposalInput(share.costPartCents, shareDepreciation, depreciation - posted, proceedsCents))
    : disposalGainLoss({ costCents: asset.purchasePriceCents || 0, postedDepreciationCents: posted, catchUpCents: depreciation - posted, proceedsCents });
  const dateNotFuture = date <= today;
  const dateNotBeforePurchase = !asset.purchaseDate || date >= asset.purchaseDate.slice(0, 10);
  const validation = !validDate ? t('disposeAssetDialog.chooseDate')
    : !dateNotFuture ? t('disposeAssetDialog.dateInFuture')
      : !dateNotBeforePurchase ? t('disposeAssetDialog.dateBeforePurchase', { date: formatDate(asset.purchaseDate) })
        : proceedsCents > 0 && !proceedsAccountId ? t('disposeAssetDialog.chooseMoneyAccount')
          : gainLoss !== 0 && !gainLossAccountId ? t('disposeAssetDialog.chooseGainLossAccount')
            : !asset.assetAccountId && !assetAccountId ? t('disposeAssetDialog.chooseAssetAccount') : '';

  const submit = async () => {
    if (savingRef.current || validation) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const data = await runCommand<{ gainLossCents?: number }>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(asset.id)}/disposal`,
        method: 'POST',
        body: {
          date, proceedsCents,
          ...(proceedsCents > 0 && proceedsAccountId ? { proceedsAccountId } : {}),
          ...(gainLossAccountId ? { gainLossAccountId } : {}),
          ...(!asset.assetAccountId && assetAccountId ? { assetAccountId } : {}),
          ...(share ? { portionPercent: percent } : {}),
        },
      });
      const base = share
        ? t(proceedsCents > 0 ? 'disposeAssetDialog.partOfSold' : 'disposeAssetDialog.partOfScrapped', { percent, name: asset.name })
        : t(proceedsCents > 0 ? 'disposeAssetDialog.soldName' : 'disposeAssetDialog.scrappedName', { name: asset.name });
      const outcome = data.gainLossCents
        ? ` ${t(data.gainLossCents > 0 ? 'disposeAssetDialog.gainDisposal' : 'disposeAssetDialog.lossDisposal', { amount: formatCurrency(Math.abs(data.gainLossCents), currency) })}`
        : '';
      toast.success(`${base}${outcome}`);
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
          <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{t('disposeAssetDialog.sellScrap', { name: asset.name })}</h2>
          <button type="button" onClick={requestClose} disabled={saving} aria-busy={saving || undefined} aria-label={t('assetLabels.close')} className="dialog-close p-1 rounded-lg text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-50">
            <X aria-hidden="true" className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="dispose-date" className="block font-semibold text-[var(--text)] mb-1">{t('disposeAssetDialog.dateSoldScrapped')}</label>
              <input id="dispose-date" type="date" value={date} max={today} onChange={e => setDate(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
            </div>
            <div>
              <label htmlFor="dispose-received" className="block font-semibold text-[var(--text)] mb-1">{t('disposeAssetDialog.amountReceived0IfScrapped')}</label>
              <div className="flex items-center gap-1">
                <input id="dispose-received" inputMode="decimal" value={received} onChange={e => setReceived(e.target.value)} className={`input-field ${field} font-mono`} />
                <span className="text-xs text-[var(--muted)]">{currency}</span>
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="dispose-how-much" className="block font-semibold text-[var(--text)] mb-1">{t('disposeAssetDialog.howMuch')}</label>
              <select id="dispose-how-much" value={howMuch} onChange={e => setHowMuch(e.target.value as 'all' | 'part')} className={['input-field', field].filter(Boolean).join(' ')}>
                <option value="all">{t('disposeAssetDialog.all')}</option>
                <option value="part">{t('disposeAssetDialog.part')}</option>
              </select>
            </div>
            {howMuch === 'part' && (
              <div>
                <label htmlFor="dispose-percent" className="block font-semibold text-[var(--text)] mb-1">{t('disposeAssetDialog.shareSoldScrapped')}</label>
                <input id="dispose-percent" inputMode="decimal" value={percentText} onChange={e => setPercentText(e.target.value)} className={`input-field ${field} font-mono`} />
              </div>
            )}
          </div>
          {partProblem && percentText.trim() !== '' && <p role="alert" className="text-[var(--neg)]">{partProblem}</p>}
          {proceedsCents > 0 && (
            <div>
              <label htmlFor="dispose-proceeds" className="block font-semibold text-[var(--text)] mb-1">{t('disposeAssetDialog.moneyWent')}</label>
              <select id="dispose-proceeds" value={proceedsAccountId} onChange={e => setProceedsAccountId(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
                <option value="">{t('constructionActions.choose')}</option>
                {moneyAccounts.map(a => <option key={a.id} value={a.id}>{label(a)}</option>)}
              </select>
            </div>
          )}
          {!asset.assetAccountId && (
            <div>
              <label htmlFor="dispose-asset-account" className="block font-semibold text-[var(--text)] mb-1">{t('disposeAssetDialog.accountAsset')}</label>
              <select id="dispose-asset-account" value={assetAccountId} onChange={e => setAssetAccountId(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
                <option value="">{t('constructionActions.choose')}</option>
                {assetSide.map(a => <option key={a.id} value={a.id}>{label(a)}</option>)}
              </select>
            </div>
          )}
          {gainLoss !== 0 && (
            <div>
              <label htmlFor="dispose-gain-loss" className="block font-semibold text-[var(--text)] mb-1">{gainLoss > 0 ? t('disposeAssetDialog.accountGain') : t('disposeAssetDialog.accountLoss')}</label>
              <select id="dispose-gain-loss" value={gainLossAccountId} onChange={e => setGainLossAccountId(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
                <option value="">{t('constructionActions.choose')}</option>
                {gainLossAccounts.map(a => <option key={a.id} value={a.id}>{label(a)}</option>)}
              </select>
            </div>
          )}
          <p role="status" className="text-[var(--text)] bg-[var(--ink)] border border-[var(--line)] rounded-lg p-3">
            {t(share ? depreciation > posted ? 'disposeAssetDialog.bookValueDateCostDepreciation' : 'disposeAssetDialog.bookValueDateCostDepreciation2' : depreciation > posted ? 'disposeAssetDialog.bookValueDateCostDepreciation3' : 'disposeAssetDialog.bookValueDateCostDepreciation4', { percent, amount: formatCurrency(book, currency), amount2: formatCurrency(shareCost, currency), amount3: formatCurrency(shareDepreciation, currency), amount4: formatCurrency(depreciation - posted, currency) })}{' '}
            <>{gainLoss === 0 ? t('disposeAssetDialog.noGainLoss') : t(gainLoss > 0 ? 'disposeAssetDialog.gainDisposal' : 'disposeAssetDialog.lossDisposal', { amount: formatCurrency(Math.abs(gainLoss), currency) })}</>
            {share && <> {t('disposeAssetDialog.costStaysRegister', { amount: formatCurrency(share.remainingCostCents, currency) })}</>}
          </p>
          {validation && <p role="alert" className="text-[var(--neg)]">{validation}</p>}
          <div className="flex justify-end gap-3 pt-1">
            <button type="button" disabled={saving} aria-busy={saving} onClick={requestClose} className="px-4 py-2 text-sm rounded-lg text-[var(--text)] hover:bg-[var(--ink)] disabled:opacity-50">{t('constructionActions.cancel')}</button>
            <button type="button" disabled={saving || Boolean(validation) || Boolean(partProblem) || receivedProblem} aria-busy={saving} onClick={() => void submit()} className="px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--neg)] text-[var(--on-neg)] disabled:opacity-50">
              {saving ? t('disposeAssetDialog.posting') : proceedsCents > 0 ? t('disposeAssetDialog.recordSale') : t('disposeAssetDialog.recordAsScrapped')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
