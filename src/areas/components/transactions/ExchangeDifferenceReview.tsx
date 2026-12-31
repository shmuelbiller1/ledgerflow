import React from 'react';
import { formatCurrency } from '../../lib/utils';
import { getLineDimension, extractUniqueDimensionPaths } from '../../lib/dimensionUtils';
import { buildTransactionLineDimensionPatch } from '../../lib/dimensionNodeActions';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { RowTable } from '../ui/RowTable';
import type { TransactionEditModalModel } from './TransactionEditModal';
import { transactionsWords } from '../../locales/areas/transactions';
import { useArea } from '../../locales/useArea';

type Props = Pick<TransactionEditModalModel, 'fxAccounts' | 'fxAccountId' | 'setFxAccountId' | 'fxLabels' | 'setFxLabelsChosen'
  | 'fxApproved' | 'setFxApprovedKey' | 'fxPreviewKey' | 'accounts' | 'baseCurrency' | 'lineKeys' | 'activeDimensions' | 'dimensionNodes'
  | 'transaction' | 'transactions' | 'formId'> & { fxPreview: NonNullable<TransactionEditModalModel['fxPreview']> };

/**
 * The exchange-difference review (#1093): the proposed entry in the home currency, the gain/loss account, the
 * labels on the generated line (CUR-3) and the explicit approval. Nothing is posted from here.
 */
export default function ExchangeDifferenceReview({ fxPreview, fxAccounts, fxAccountId, setFxAccountId, fxLabels, setFxLabelsChosen, fxApproved,
  setFxApprovedKey, fxPreviewKey, accounts, baseCurrency, lineKeys, activeDimensions, dimensionNodes, transaction, transactions, formId }: Props) {
  const t = useArea(transactionsWords);
  const workspaceProjects = useLedgerStore(s => s.projects || []);
  const fxReviewRows = [
    ...fxPreview.lines.map((line, position) => ({
      key: `source:${lineKeys[position]}`,
      account: accounts.find(account => account.id === line.accountId)?.name || line.accountName,
      sourceAmount: formatCurrency(fxPreview.sourceLines[position].amountCents, fxPreview.sourceLines[position].currency),
      rate: String(fxPreview.sourceLines[position].exchangeRate),
      homeAmount: formatCurrency(line.amountCents, baseCurrency),
    })),
    { key: 'exchange-difference', account: fxAccounts.find(account => account.id === fxAccountId)?.name || t('exchangeDifferenceReview.exchangeGainLossChooseAccount'),
      sourceAmount: '—', rate: '—', homeAmount: formatCurrency(fxPreview.differenceCents, baseCurrency) },
  ];
  return (
    <section aria-label={t('exchangeDifferenceReview.reviewExchangeDifference')} className="px-6 py-4 border-t border-[var(--line)] space-y-3">
      <h3 className="font-semibold">{t('exchangeDifferenceReview.theseLineRatesLeaveExchange')}</h3>
      <p className="text-sm">{t('exchangeDifferenceReview.recordEntryKeepingEachSource', { baseCurrency, amount: formatCurrency(fxPreview.differenceCents, baseCurrency) })}</p>
      <label className="block text-sm">{t('exchangeDifferenceReview.exchangeGainLossAccount')}
        <select aria-label={t('exchangeDifferenceReview.exchangeGainLossAccount')} value={fxAccountId}
          onChange={event => { setFxAccountId(event.target.value); setFxApprovedKey(''); }}
          className="input-field block min-h-11 w-full border rounded px-3 bg-[var(--surface)]">
          <option value="">{t('exchangeDifferenceReview.chooseAccount')}</option>
          {fxAccounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
        </select>
      </label>
      {fxAccounts.length === 0 && <p role="status">{t('exchangeDifferenceReview.addActiveIncomeExpenseAccount')}</p>}
      {/* CUR-3: labels on the exchange-difference line, so a required-label rule on the gain/loss account is met.
          Prefilled with what every source line agrees on; a change needs the line approved again. */}
      {activeDimensions.filter(d => d.id !== 'category').length > 0 && (
        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="text-sm font-semibold">{t('exchangeDifferenceReview.labelsExchangeDifferenceLine')}</legend>
          {activeDimensions.filter(d => d.id !== 'category').map(dim => {
            const labelLine = { accountId: fxAccountId, amountCents: 0, ...fxLabels };
            const value = getLineDimension(labelLine, transaction, dim.id, dimensionNodes);
            const shown = value === 'Unassigned' ? '' : dim.id === 'project' ? workspaceProjects.find(p => p.id === value)?.name || value : value;
            const options = Array.from(new Set([
              ...(dimensionNodes || []).filter(n => n.dimensionId === dim.id && n.status !== 'archived').map(n => n.description),
              ...(dim.id === 'project' ? workspaceProjects.map(p => p.name) : []),
              ...extractUniqueDimensionPaths(transactions, dim.id),
            ]));
            return (
              <label key={dim.id} className="block text-sm">{dim.name}
                <input aria-label={t('exchangeDifferenceReview.exchangeDifferenceLine', { name: dim.name })} list={`${formId}-fx-dim-${dim.id}`} value={shown}
                  onChange={event => {
                    const patch = buildTransactionLineDimensionPatch(labelLine, dim.id, event.target.value, dimensionNodes, workspaceProjects);
                    const next = { ...labelLine, ...patch };
                    setFxLabelsChosen({ project: next.project, department: next.department, location: next.location, class: next.class, dimensions: next.dimensions });
                    setFxApprovedKey('');
                  }}
                  placeholder={t('exchangeDifferenceReview.typeSelect', { name: dim.name.toLowerCase() })}
                  className="input-field block min-h-11 w-full border rounded px-3 bg-[var(--surface)]" />
                <datalist id={`${formId}-fx-dim-${dim.id}`}>{options.map(o => <option key={o} value={o}>{o}</option>)}</datalist>
              </label>
            );
          })}
        </fieldset>
      )}
      <label className="flex items-center gap-2 min-h-11 text-sm">
        <input type="checkbox" checked={fxApproved} disabled={!fxAccountId}
          onChange={event => setFxApprovedKey(event.target.checked ? fxPreviewKey : '')} />
        {t('exchangeDifferenceReview.includeReviewedExchangeDifferenceLine')}
      </label>
      <div role="region" aria-label={t('exchangeDifferenceReview.proposedExchangeDifferenceLines')} tabIndex={0} /* NOSONAR: keyboard users need access to horizontal scrolling */ className="overflow-x-auto">
        <RowTable caption={<>{t('exchangeDifferenceReview.proposedEntry', { baseCurrency })}</>} captionClassName="text-center"
          tableClassName="w-full text-sm" rows={fxReviewRows} rowKey={row => row.key}
          columns={[
            { header: t('exchangeDifferenceReview.account'), cell: row => row.account },
            { header: t('exchangeDifferenceReview.sourceAmount'), align: 'right', cell: row => row.sourceAmount },
            { header: t('exchangeDifferenceReview.rate', { baseCurrency }), align: 'right', cell: row => row.rate },
            { header: t('exchangeDifferenceReview.homeAmount'), align: 'right', cell: row => row.homeAmount },
          ]} />
      </div>
    </section>
  );
}
