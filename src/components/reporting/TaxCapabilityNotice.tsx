import React, { useMemo } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useUIStore } from '../../stores/useUIStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { summarizeProfileFacts, taxCapabilityFor } from '../../lib/tax/capability';
import type { TaxProfiles } from '../../lib/tax/profile';
import { fill, useSharedReportText } from './reportTextShared';

interface Props {
  screenId: string;
  profiles?: TaxProfiles | null;
  /**
   * C-55: paper only. A screen that prints just its own sheet (`printElementById`) leaves the shell's badge off the
   * page; it puts this one line inside the sheet instead, hidden on screen so the screen still shows one badge.
   */
  printOnly?: boolean;
}

/**
 * C-55 & C-60: Displays the screen's honest capability badge (`Calculation only`, `Reviewed`, or
 * `Filing-ready`) and warns when outcomes depend on declared facts without verified evidence. The
 * counts include the facts kept directly (C-56's Settings → Facts), so verifying one there lowers
 * the declared count here, and the button opens that screen to do it.
 */
export default function TaxCapabilityNotice({ screenId, profiles, printOnly = false }: Props) {
  const reportText = useSharedReportText();
  const goToPage = useUIStore(s => s.goToPage);
  const directFacts = useAuthStore(s => s.getCurrentWorkspace()?.factSources);
  const level = taxCapabilityFor(screenId);
  const facts = useMemo(() => summarizeProfileFacts(profiles, directFacts), [profiles, directFacts]);

  const badge = level === 'filing-ready'
    ? reportText('r.cap.badge.filing', 'Filing-ready')
    : level === 'reviewed'
      ? reportText('r.cap.badge.reviewed', 'Reviewed by an accountant')
      : reportText('r.cap.badge.calc', 'Calculation only');

  const summary = level === 'filing-ready'
    ? reportText('r.cap.summary.filing', 'Validated against the authority format for this period.')
    : level === 'reviewed'
      ? reportText('r.cap.summary.reviewed', 'Reviewed by an accountant — confirm no entries changed since review before filing.')
      : reportText('r.cap.summary.calc', 'Check these figures with an accountant before filing with a tax authority.');

  if (printOnly) {
    return (
      <p data-testid="tax-capability-print" className="hidden print:block text-xs text-[var(--text)]">
        <strong>{badge}</strong> — {summary}
      </p>
    );
  }

  return (
    <div data-testid="tax-capability-notice" className="rounded-xl border border-[var(--warn-line)]/30 bg-[var(--warn)]/5 px-4 py-3 text-xs space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <ShieldAlert aria-hidden="true" size={14} className="text-[var(--warn)] shrink-0" />
        <span className="inline-flex items-center rounded-md border border-[var(--warn-line)]/40 bg-[var(--warn)]/10 px-2 py-0.5 font-bold text-[var(--text)]">
          {badge}
        </span>
        <span className="text-[var(--muted)]">{summary}</span>
      </div>
      {facts.hasUnverified && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[var(--muted)]">
          <span>
            {fill(
              reportText(
                'r.cap.declared-facts',
                'Outcomes depend on {declared} declared fact(s) without verified evidence ({verified} verified); verify them in Settings → Facts before relying on them.',
              ),
              { declared: facts.declaredCount, verified: facts.verifiedCount },
            )}
          </span>
          <button
            type="button"
            onClick={() => goToPage({ tab: 'settings', sub: 'facts' })}
            data-print-hide
            className="min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 font-semibold text-[var(--text)]"
          >
            {reportText('r.cap.open-facts', 'Verify declared facts')}
          </button>
        </div>
      )}
    </div>
  );
}
