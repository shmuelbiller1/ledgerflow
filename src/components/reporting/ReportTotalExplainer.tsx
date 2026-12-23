import React from 'react';
import { useUIStore } from '../../stores/useUIStore';
import { explanationsForReport } from '../../lib/reportTotalExplanations';
import { useReportText } from './useReportText';
import ExpandableSection from '../ui/ExpandableSection';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

/**
 * A-202: "what does this number mean?" — a disclosure under the report that explains, in plain
 * words, the totals a reader is most likely to misread. It prints nothing (`data-print-hide`) and
 * changes no figure: it is the same report, explained.
 *
 * The panel is only rendered for a report that has an explanation entry, so a report without one
 * shows no empty control.
 */
export default function ReportTotalExplainer({ reportId }: { reportId: string }) {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const language = useUIStore((state) => (state.language === 'he' ? 'he' : 'en'));
  const explanations = explanationsForReport(reportId);
  if (!explanations.length) return null;

  const text = language === 'he'
    ? {
        summary: 'מה המשמעות של המספר הזה?',
        intro:
          'הסבר במילים פשוטות לכל סה\u0022כ בדוח הזה: מה הוא כולל, מה הוא משאיר בחוץ, ומה אסור להסיק ממנו. ההסבר מתאר את החישוב שהפיק את המספר.',
        what: 'מה זה',
        includes: 'מה נכלל',
        leavesOut: 'מה אינו נכלל',
        notProves: 'מה זה לא מוכיח',
      }
    : {
        summary: t('reportTotalExplainer.whatDoesNumberMean'),
        intro:
          t('reportTotalExplainer.plainWordsEachTotalReport'),
        what: reportText('r.what-it-is', 'What it is'),
        includes: t('reportTotalExplainer.whatCounts'),
        leavesOut: t('reportTotalExplainer.whatLeavesOut'),
        notProves: t('reportTotalExplainer.whatDoesNotProve'),
      };

  return (
    <ExpandableSection
      printHide
      dataTestId="report-total-explainer"
      title={text.summary}
      dir={language === 'he' ? 'rtl' : 'ltr'}
      lang={language}
    >
      <p className="text-sm text-[var(--muted)] pb-2">{text.intro}</p>
      <dl className="space-y-4 pb-2">
        {explanations.map((explanation) => (
          <div key={explanation.id} className="border-t border-[var(--line)] pt-3">
            <dt className="text-sm font-semibold">
              <bdi>{explanation.total[language]}</bdi>
            </dt>
            <dd className="mt-1 space-y-1 text-sm">
              <p>
                <span className="font-medium">{text.what}: </span>
                <bdi>{explanation.what[language]}</bdi>
              </p>
              <p>
                <span className="font-medium">{text.includes}: </span>
                <bdi>{explanation.includes[language]}</bdi>
              </p>
              <p>
                <span className="font-medium">{text.leavesOut}: </span>
                <bdi>{explanation.leavesOut[language]}</bdi>
              </p>
              <p>
                <span className="font-medium">{text.notProves}: </span>
                <bdi>{explanation.notProves[language]}</bdi>
              </p>
            </dd>
          </div>
        ))}
      </dl>
    </ExpandableSection>
  );
}
