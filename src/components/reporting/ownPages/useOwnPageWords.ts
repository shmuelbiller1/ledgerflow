import { useArea } from '../../../locales/useArea';
import { reportingWords } from '../../../locales/areas/reporting';
import { registeredReportScreens } from '../../../locales/both/registered-report-screens';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import type { MovingPeriod } from '../../../lib/ownPages';

/** The words of a person's own pages: what each report and each period is called. */
export function useOwnPageWords() {
  const t = useArea(reportingWords);
  return {
    t,
    reportName: (id: string): string => (id === 'month-end-checklist' ? t('ownPages.monthEndChecklist')
      : registeredReportScreens.t(`registeredReportExplorer.${id}.title` as 'registeredReportExplorer.profit-and-loss.title', undefined, uiLanguageNow())),
    periodName: (period: MovingPeriod): string => ({
      'this-month': t('ownPages.thisMonth'), 'last-month': t('ownPages.lastMonth'), 'this-quarter': t('ownPages.thisQuarter'),
      'last-quarter': t('ownPages.lastQuarter'), 'this-year': t('ownPages.thisYear'), 'last-year': t('ownPages.lastYear'),
      'last-12-months': t('ownPages.last12Months'),
    })[period],
  };
}
