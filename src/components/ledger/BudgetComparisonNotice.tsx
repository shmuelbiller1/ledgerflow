import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { statementsWords } from '../../locales/areas/statements';
import { useArea } from '../../locales/useArea';

/**
 * R-2: what the P&L's budget column can be trusted for. It also asks for the budgets, so they load as soon as "compare to budget" is chosen. A failed load is reported before "still loading"
 * (a failed collection never becomes loaded), then a capped list, then the label filter (budgets are per account).
 */
export function BudgetComparisonNotice({ labelFiltered }: { labelFiltered: boolean }) {
  const t = useArea(statementsWords);
  const { loading } = useLedgerCollections('budgets');
  const health = useScreenDataHealth(['budgets']);
  const truncated = useLedgerStore(s => Boolean(s.truncatedCollections?.budgets));
  const tone = 'text-sm text-[var(--warn)] dark:text-[var(--warn)]';
  const data = health.failedKeys.length > 0
    ? t('budgetComparisonNotice.budgetsCouldNotBeLoaded')
    : loading ? t('budgetComparisonNotice.budgetsStillLoadingBudgetColumn')
    : truncated ? t('budgetComparisonNotice.onlyFirstBudgetsLoadedBudget') : '';
  return <>
    {data && <p role="status" className={tone}>{data}</p>}
    {labelFiltered && <p role="status" className={tone}>{t('budgetComparisonNotice.actualFiguresFollowLabelFilter')}</p>}
  </>;
}
