import { FlaskConical } from 'lucide-react';
import { testEnvironmentBannerShown } from '../../lib/testEnvironment';
import { BRAND_NAME } from '../../config/brand';
import { startupWords } from '../../locales/areas/startup';
import { useArea } from '../../locales/useArea';

/**
 * G-05: the invited testers' builds say plainly that the app is a private beta, to keep original records and check
 * results before relying on them, and how to report
 * a problem (G-06: the existing feedback form, `ledgerflow:feedback`). When it shows: src/lib/testEnvironment.ts.
 */
export default function TestEnvironmentBanner({ shown = testEnvironmentBannerShown() }: { shown?: boolean }) {
  const t = useArea(startupWords);
  if (!shown) return null;
  return (
    <div role="note" aria-label={t('testEnvironmentBanner.privateBeta')}
      className="shrink-0 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-3 py-1.5 bg-[var(--warn-soft)] text-[var(--warn)] text-xs sm:text-sm border-b border-[var(--warn-line)] dark:border-[var(--warn-line)]">
      <FlaskConical aria-hidden="true" className="w-4 h-4 shrink-0" />
      <span><strong>{t('testEnvironmentBanner.privateBeta2')}</strong> {t('testEnvironmentBanner.underActiveDevelopmentKeepYour', { product: BRAND_NAME })}</span>
      <button type="button" onClick={() => window.dispatchEvent(new window.Event('ledgerflow:feedback'))}
        className="min-h-8 px-2 rounded underline underline-offset-2 font-semibold hover:bg-[var(--warn-soft)]">
        {t('testEnvironmentBanner.reportProblem')}
      </button>
    </div>
  );
}
