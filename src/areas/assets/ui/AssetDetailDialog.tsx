import React, { useMemo } from 'react';
import { X } from 'lucide-react';
import type { ChartAccount, FixedAsset, Transaction } from '../../../types';
import { formatCurrency, formatDate } from '../../../lib/utils';
import { depreciationCharges } from '../reads/assetHistory';
import DepreciationScheduleTable from './DepreciationScheduleTable';
import { assetsWords } from '../../../locales/areas/assets';
import { useArea } from '../../../locales/useArea';
import { useDialog } from '../../../hooks/useDialog';

/**
 * F-5: one asset on one screen — its fields, the accounts it sits in, its depreciation history
 * from the posted entries, and the schedule the month-end run follows.
 */
export default function AssetDetailDialog({ asset, accounts, transactions, currency, onClose }: {
  asset: FixedAsset;
  accounts: ChartAccount[];
  transactions: Transaction[];
  currency: string;
  onClose: () => void;
}) {
  const t = useArea(assetsWords);
  const { dialogProps, titleId } = useDialog(onClose, true);
  const accountName = (id?: string) => (id ? accounts.find(a => a.id === id)?.name || id : '—');
  const noLife = !(asset.usefulLifeYears > 0);
  const history = useMemo(() => {
    const charges = depreciationCharges(transactions).get(asset.id) || [];
    return [...charges].sort((a, b) => a.date.localeCompare(b.date) || a.month.localeCompare(b.month));
  }, [asset.id, transactions]);
  const inServiceOn = asset.placedInService?.date || (asset.status === 'active' && !asset.awaitingService ? asset.purchaseDate : '');

  const row = (label: string, value: React.ReactNode) => (
    <div className="grid grid-cols-2 gap-3 py-1.5 border-b border-[var(--line)] last:border-0">
      <dt className="text-[var(--muted)]">{label}</dt>
      <dd className="text-[var(--text)] font-medium break-words">{value}</dd>
    </div>
  );

  return (
    <div {...dialogProps} data-testid="asset-detail" className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
      <div className="rounded-xl shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto border border-[var(--line)] bg-[var(--surface)]">
        <div className="p-4 border-b border-[var(--line)] flex items-center justify-between sticky top-0 bg-[var(--surface)]">
          <h2 id={titleId} className="text-base font-bold text-[var(--text)]">{t('fixedAssetsView.assetDetails', { name: asset.name })}</h2>
          <button type="button" onClick={onClose} className="dialog-close p-1.5 text-[var(--muted)] rounded-md" aria-label={t('assetLabels.close')}>
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <div className="p-5 space-y-5 text-xs">
          <dl>
            {row(t('fixedAssetsView.name'), asset.name)}
            {row(t('fixedAssetsView.kind'), asset.kind || '—')}
            {row(t('fixedAssetsView.statusLabel'), asset.status === 'disposed'
              ? t('fixedAssetsView.disposedLabel')
              : asset.status === 'in_progress'
                ? t(asset.awaitingService ? 'fixedAssetsView.notYetInService' : 'fixedAssetsView.beingBuiltConstructionProgress')
                : t('fixedAssetsView.inServiceNow'))}
            {row(t('fixedAssetsView.bought'), formatDate(asset.purchaseDate))}
            {row(t('fixedAssetsView.inServiceOn'), inServiceOn ? formatDate(inServiceOn) : t('fixedAssetsView.notYetInService'))}
            {row(t('fixedAssetsView.method'), t('fixedAssetsView.straightLine'))}
            {row(t('fixedAssetsView.life'), noLife ? t('fixedAssetsView.noUsefulLife') : t('fixedAssetsView.yr', { usefulLifeYears: asset.usefulLifeYears }))}
            {row(t('fixedAssetsView.cost'), formatCurrency(asset.purchasePriceCents, currency))}
            {row(t('fixedAssetsView.valueEndSalvage'), formatCurrency(asset.salvageValueCents || 0, currency))}
            {row(t('fixedAssetsView.assetAccount'), accountName(asset.assetAccountId))}
            {row(t('fixedAssetsView.accumulatedDepreciationAccount'), accountName(asset.accumulatedAccountId))}
            {row(t('fixedAssetsView.depreciationExpenseAccount'), accountName(asset.expenseAccountId))}
            {row(t('fixedAssetsView.accumulatedDepreciation'), formatCurrency(asset.accumulatedDepreciationCents || 0, currency))}
            {row(t('depreciationScheduleTable.bookValue'), formatCurrency((asset.purchasePriceCents || 0) - (asset.accumulatedDepreciationCents || 0), currency))}
          </dl>
          {noLife && <p data-testid="asset-detail-no-life" className="rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 text-[var(--muted)]">{t('fixedAssetsView.noUsefulLife')}</p>}
          <section className="space-y-2">
            <h3 className="text-sm font-bold text-[var(--text)]">{t('fixedAssetsView.depreciationHistory')}</h3>
            {history.length === 0 ? <p className="text-[var(--muted)]">{t('fixedAssetsView.noDepreciationPosted')}</p> : (
              <div className="overflow-x-auto rounded-lg border border-[var(--line)]">
                <table className="w-full text-xs" data-testid="asset-depreciation-history">
                  <caption className="sr-only">{t('fixedAssetsView.depreciationHistory')}</caption>
                  <thead>
                    <tr className="border-b border-[var(--line)] text-[var(--muted)]">
                      <th scope="col" className="text-left p-2 font-semibold">{t('fixedAssetsView.date')}</th>
                      <th scope="col" className="text-left p-2 font-semibold">{t('fixedAssetsView.month')}</th>
                      <th scope="col" className="text-left p-2 font-semibold">{t('fixedAssetsView.entryType')}</th>
                      <th scope="col" className="text-right p-2 font-semibold">{t('fixedAssetsView.amount')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map(c => (
                      <tr key={`${c.date}-${c.month}-${c.cents}-${c.run ? 'run' : 'disposal'}`} className="border-b border-[var(--line)] last:border-0">
                        <td className="p-2">{formatDate(c.date)}</td>
                        <td className="p-2">{c.month}</td>
                        <td className="p-2">{t(c.run ? 'fixedAssetsView.monthlyRun' : 'fixedAssetsView.disposal')}</td>
                        <td className="p-2 text-right font-mono tabular-nums">{formatCurrency(c.cents, currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <section className="space-y-2">
            <h3 className="text-sm font-bold text-[var(--text)]">{t('fixedAssetsView.schedule')}</h3>
            <DepreciationScheduleTable asset={asset} currency={currency} />
          </section>
        </div>
      </div>
    </div>
  );
}
