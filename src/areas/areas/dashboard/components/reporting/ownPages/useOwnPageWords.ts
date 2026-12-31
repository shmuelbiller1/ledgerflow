import { useArea } from '../../../locales/useArea';
import { reportingWords } from '../../../locales/areas/reporting';
import { registeredReportScreens } from '../../../locales/both/registered-report-screens';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import type { MovingPeriod } from '../../../lib/ownPages';

/** Reports whose name is kept with these pages. */
export const NAMED_HERE = {
  'month-end-checklist': 'ownPages.monthEndChecklist', profitability: 'ownPages.profitability',
  'depreciation-ledger': 'ownPages.depreciationLedger', 'vendor-1099-readiness': 'ownPages.vendor1099', 'vendor-withholding': 'ownPages.vendorWithholding',
} as const;

/** The words of a person's own pages: what each report and each period is called. */
export function useOwnPageWords() {
  const t = useArea(reportingWords);
  return {
    t,
    reportName: (id: string): string => (Object.hasOwn(NAMED_HERE, id) ? t(NAMED_HERE[id as keyof typeof NAMED_HERE])
      : registeredReportScreens.t(`registeredReportExplorer.${id}.title` as 'registeredReportExplorer.profit-and-loss.title', undefined, uiLanguageNow())),
    periodName: (period: MovingPeriod): string => ({
      'this-month': t('ownPages.thisMonth'), 'last-month': t('ownPages.lastMonth'), 'this-quarter': t('ownPages.thisQuarter'),
      'last-quarter': t('ownPages.lastQuarter'), 'this-year': t('ownPages.thisYear'), 'last-year': t('ownPages.lastYear'),
      'last-12-months': t('ownPages.last12Months'),
    })[period],
  };
}
