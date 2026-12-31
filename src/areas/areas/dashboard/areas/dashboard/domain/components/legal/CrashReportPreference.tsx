import React, { useId, useState, useSyncExternalStore } from 'react';
import { isOptionalTelemetryAllowed, setCookieConsent, subscribeCookieConsent } from '../../lib/cookieConsent';
import { legalWords } from '../../locales/areas/legal';
import { useArea } from '../../locales/useArea';

/** A browser privacy preference; no workspace privilege is needed to change it. */
export default function CrashReportPreference() {
  const t = useArea(legalWords);
  const id = useId();
  const enabled = useSyncExternalStore(subscribeCookieConsent, isOptionalTelemetryAllowed, () => false);
  const [saveFailed, setSaveFailed] = useState(false);

  return (
    <section aria-labelledby={`${id}-title`} className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4">
      <h3 id={`${id}-title`} className="text-base font-semibold">{t('crashReportPreference.crashReports')}</h3>
      <p id={`${id}-description`} className="text-sm text-[var(--muted)]">
        {t('crashReportPreference.sendErrorDetailsHelpUs')}
      </p>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={enabled}
          aria-describedby={`${id}-description`}
          onChange={event => setSaveFailed(!setCookieConsent(event.currentTarget.checked ? 'all' : 'essential'))}
        />
        {t('crashReportPreference.sendAutomaticCrashReports')}
      </label>
      {saveFailed && <p role="alert" className="text-sm">{t('crashReportPreference.yourBrowserCouldntSaveChoice')}</p>}
    </section>
  );
}
