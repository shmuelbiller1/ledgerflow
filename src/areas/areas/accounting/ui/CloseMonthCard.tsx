import { CalendarClock, ChevronRight } from 'lucide-react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useUIStore } from '../../../stores/useUIStore';
import { useArea } from '../../../locales/useArea';
import { dashboardWords } from '../../../locales/areas/dashboard';
import { closeMonthPrompt } from '../domain/closeMonthPrompt';
import { getLocalDateISO } from '../../../lib/utils';
import { monthTitle } from '../../../lib/monthTitle';
import type { PeriodLockSettings } from '../../../lib/periodLock';

/**
 * Step 21: the month-end reminder on the Overview. When the newest ended month is still open to
 * close, one line names the month and one button opens Month-End Close. It only reads the lock
 * dates; it does not close anything and does not change the close screen.
 */
export default function CloseMonthCard() {
  const t = useArea(dashboardWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const goToPage = useUIStore(s => s.goToPage);
  const prompt = closeMonthPrompt(getLocalDateISO(), (workspace as PeriodLockSettings | null) ?? null);
  if (!prompt) return null;
  const month = monthTitle(prompt.month);
  return (
    <section aria-labelledby="close-month-title" className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-start gap-3">
        <CalendarClock aria-hidden="true" size={18} className="mt-0.5 shrink-0 text-[var(--muted)]" />
        <div>
          <h2 id="close-month-title" className="text-sm font-bold text-[var(--text)]">{t('closeMonthCard.title', { month })}</h2>
          <p className="mt-1 text-sm text-[var(--muted)]">{t('closeMonthCard.line')}</p>
        </div>
      </div>
      <button type="button" onClick={() => goToPage({ tab: 'month-end-close' })} className="btn-tonal min-h-11">
        {t('closeMonthCard.open')}
        <ChevronRight aria-hidden="true" size={16} className="rtl:rotate-180" />
      </button>
    </section>
  );
}
