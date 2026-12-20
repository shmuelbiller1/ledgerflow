import type { MouseEvent } from 'react';
import { Scale } from 'lucide-react';
import { getFiscalYearBounds } from '../../lib/fiscalCalendar';
import { reportStateToParams } from '../../lib/reportPermalink';
import { RULE_TRAIL_REPORT, ruleTrailFocusId } from '../../lib/rules/ruleTrailFocus';
import { useSharedReportText } from '../reporting/reportTextShared';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';

/**
 * #1319 line 92: from an invoice or a bill to the rule outcome viewer, opened on the document's own date with the
 * document chosen, so its evidence trail (each line's rules, why, what is missing, the official source) is one
 * click away. The viewer is the one place the trail is worked out; this only opens it.
 */
export default function TaxRuleTrailLink({ kind, id, date }: { kind: 'invoice' | 'bill'; id: string; date: string }) {
  const text = useSharedReportText();
  const fiscalStart = useAuthStore(s => s.getCurrentWorkspace()?.fiscalYearStartMonth) || 1;
  const day = /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : '';
  if (!id || !day) return null;
  const params = reportStateToParams({
    report: RULE_TRAIL_REPORT, year: getFiscalYearBounds(day, fiscalStart).fiscalYear, timeframe: 'month',
    quarter: 0, month: Number(day.slice(5, 7)) - 1, compare: 'none', startDate: day, endDate: day,
  });
  params.set('focus', ruleTrailFocusId(kind, id));
  const href = `?${params.toString()}#reports`;
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    window.history.pushState(window.history.state, '', href);
    useUIStore.getState().goToPage({ tab: 'reports', sub: 'rule-outcomes' });
    window.dispatchEvent(new window.Event('ledgerflow:report-link'));
  };
  return (
    <div className="space-y-1">
      <a href={href} onClick={open} className="min-h-11 inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] underline">
        <Scale aria-hidden="true" size={14} />
        {text('r.rov.link', 'Why this tax? See the rules found for this document')}
      </a>
      <p className="text-xs text-[var(--muted)]">{text('r.rov.link-note', 'Which tax rules apply to each line and why, which do not and why, and the official source of each. The tax charged is the tax code chosen on the document; the rules suggest it, they do not set it.')}</p>
    </div>
  );
}
