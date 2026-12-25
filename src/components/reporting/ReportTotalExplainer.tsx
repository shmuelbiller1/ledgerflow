import { directionOf } from '../../lib/i18n/uiLanguage';
import { reportHelpRows } from '../../locales/both/report-help';
import { localized } from '../../locales/config';
import React from 'react';
import { useUIStore } from '../../stores/useUIStore';
import { explanationsForReport } from '../../lib/reportTotalExplanations';
import { useReportText } from './useReportText';
import ExpandableSection from '../ui/ExpandableSection';

/**
 * A-202: "what does this number mean?" — a disclosure under the report that explains, in plain
 * words, the totals a reader is most likely to misread. It prints nothing (`data-print-hide`) and
 * changes no figure: it is the same report, explained.
 *
 * The panel is only rendered for a report that has an explanation entry, so a report without one
 * shows no empty control.
 */
export default function ReportTotalExplainer({ reportId }: { reportId: string }) {
  const reportText = useReportText();
  const language = useUIStore((state) => state.language);
  const explanations = explanationsForReport(reportId);
  if (!explanations.length) return null;

  const text = {
    summary: localized(reportHelpRows['reportTotalExplainer.summary'], language),
    intro: localized(reportHelpRows['reportTotalExplainer.intro'], language),
    what: reportText('r.what-it-is', 'What it is'),
    includes: localized(reportHelpRows['reportTotalExplainer.includes'], language),
    leavesOut: localized(reportHelpRows['reportTotalExplainer.leavesOut'], language),
    notProves: localized(reportHelpRows['reportTotalExplainer.notProves'], language),
  };

  return (
    <ExpandableSection
      printHide
      dataTestId="report-total-explainer"
      title={text.summary}
      dir={directionOf(language)}
      lang={language}
    >
      <p className="text-sm text-[var(--muted)] pb-2">{text.intro}</p>
      <dl className="space-y-4 pb-2">
        {explanations.map((explanation) => (
          <div key={explanation.id} className="border-t border-[var(--line)] pt-3">
            <dt className="text-sm font-semibold">
              <bdi>{localized(explanation.total, language)}</bdi>
            </dt>
            <dd className="mt-1 space-y-1 text-sm">
              <p>
                <span className="font-medium">{text.what}: </span>
                <bdi>{localized(explanation.what, language)}</bdi>
              </p>
              <p>
                <span className="font-medium">{text.includes}: </span>
                <bdi>{localized(explanation.includes, language)}</bdi>
              </p>
              <p>
                <span className="font-medium">{text.leavesOut}: </span>
                <bdi>{localized(explanation.leavesOut, language)}</bdi>
              </p>
              <p>
                <span className="font-medium">{text.notProves}: </span>
                <bdi>{localized(explanation.notProves, language)}</bdi>
              </p>
            </dd>
          </div>
        ))}
      </dl>
    </ExpandableSection>
  );
}
