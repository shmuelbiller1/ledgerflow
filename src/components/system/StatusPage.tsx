import React, { useEffect, useState } from 'react';
import { useVisibilityPolling } from '../../hooks/useVisibilityPolling';

import { BRAND_NAME } from '../../config/brand';
import { runCommand } from '../../lib/runCommand';
import { systemWords } from '../../locales/areas/system';
import { useArea } from '../../locales/useArea';
import { screenLocale } from '../../lib/monthTitle';
/**
 * Public status page at /status (L-17, BO-06, G-14): each part of LedgerFlow and whether it works,
 * from GET /api/v1/public/status. Needs no sign-in, so people can check it when they can't log in.
 */

type ComponentState = 'operational' | 'degraded' | 'down' | 'not_configured';

interface StatusComponent {
  id: string;
  name: string;
  state: ComponentState;
  detail: string;
}

interface SystemStatus {
  state: 'operational' | 'degraded' | 'down';
  checkedAt: string;
  components: StatusComponent[];
}

const STATE_LABEL: Record<ComponentState, string> = {
  get operational() { return systemWords.t('statusPage.working'); },
  get degraded() { return systemWords.t('statusPage.problems'); },
  get down() { return systemWords.t('statusPage.notWorking'); },
  get not_configured() { return systemWords.t('statusPage.notSetUp'); },
};

const STATE_STYLE: Record<ComponentState, string> = {
  operational: 'bg-[var(--pos)]/10 text-[var(--pos)]',
  degraded: 'bg-[var(--warn-soft)] text-[var(--warn)]',
  down: 'bg-[var(--neg)]/10 text-[var(--neg)]',
  not_configured: 'bg-[var(--surface)] text-[var(--text)]',
};

const HEADLINE: Record<SystemStatus['state'], string> = {
  get operational() { return systemWords.t('statusPage.noProblemsReportedAvailableChecks'); },
  get degraded() { return systemWords.t('statusPage.somePartsHaveProblems'); },
  get down() { return systemWords.t('statusPage.serviceChecksReportOutage'); },
};

// These server checks report configuration presence, not provider availability or a successful transaction.
const CONFIGURATION_ONLY = new Set(['signin', 'email', 'payments', 'banks']);
function validStatus(value: unknown): value is SystemStatus {
  if (!value || typeof value !== 'object') return false;
  const status = value as Partial<SystemStatus>;
  return ['operational', 'degraded', 'down'].includes(String(status.state)) &&
    typeof status.checkedAt === 'string' && Number.isFinite(Date.parse(status.checkedAt)) &&
    Array.isArray(status.components) && status.components.every(c => c && typeof c.id === 'string' && typeof c.name === 'string' && typeof c.detail === 'string' && Object.hasOwn(STATE_LABEL, c.state));
}

/** Renders the public system health status page and refreshes health checks while visible. */
export default function StatusPage() {
  const t = useArea(systemWords);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [check, setCheck] = useState(0);

  useEffect(() => {
    let alive = true;
    const started = performance.now();
    // a public page: no session exists here, and `token: null` says so rather than leaving it to chance
    runCommand<unknown>({ path: '/api/v1/public/status', token: null })
      .then(data => {
        if (!alive) return;
        if (!validStatus(data)) throw new Error(systemWords.t('statusPage.invalidStatusResponse'));
        setLatencyMs(Math.max(1, Math.round(performance.now() - started)));
        setStatus(data);
        setUnreachable(false);
      })
      .catch(() => { if (alive) setUnreachable(true); });
    return () => { alive = false; };
  }, [check]);

  // look again every minute while visible/online, and catch up immediately when returning to the tab
  useVisibilityPolling(() => setCheck(n => n + 1), 60_000);

  const overall: SystemStatus['state'] | null = unreachable ? 'down' : status?.state ?? null;
  const workingCount = status?.components.filter(c => c.state === 'operational' && !CONFIGURATION_ONLY.has(c.id)).length ?? 0;
  const checkedCount = status?.components.filter(c => !CONFIGURATION_ONLY.has(c.id)).length ?? 0;

  return (
    <main className="min-h-screen bg-[var(--surface)] text-[var(--text)] py-12 px-4">
      <div className="max-w-2xl mx-auto space-y-6">
        <header className="space-y-1">
          <p className="text-sm font-semibold text-[var(--text)]">{BRAND_NAME}</p>
          <h1 className="text-2xl font-bold">{t('statusPage.systemStatus')}</h1>
          <p className="text-xs text-[var(--text)]">{t('statusPage.automaticHealthCheckEvery60')}</p>
          <p className="text-xs text-[var(--text)]">{t('statusPage.signEmailCardPaymentsBank')}</p>
        </header>

        <section aria-live="polite" className="bg-[var(--panel)] rounded-xl border border-[var(--line)] p-6">
          {overall === null ? (
            <p className="text-[var(--text)]">{t('statusPage.checking')}</p>
          ) : (
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className={`text-lg font-semibold ${overall === 'operational' ? 'text-[var(--pos)]' : overall === 'degraded' ? 'text-[var(--warn)]' : 'text-[var(--neg)]'}`}>
                  {unreachable ? t('statusPage.statusUnavailable') : HEADLINE[overall]}
                </p>
                {status && !unreachable && (
                  <p className="text-sm text-[var(--text)] mt-1">
                    {latencyMs !== null ? t('statusPage.checkedMs', { value: new Date(status.checkedAt).toLocaleString(screenLocale()), latencyMs }) : t('statusPage.checked', { value: new Date(status.checkedAt).toLocaleString(screenLocale()) })}
                  </p>
                )}
              </div>
              {status && !unreachable && (
                <span className="text-xs font-semibold px-3 py-1 rounded-full bg-[var(--surface)] text-[var(--text)] tabular-nums">
                  {t('statusPage.checksReportingOperational', { workingCount, checkedCount })}
                </span>
              )}
            </div>
          )}
        </section>

        {status && !unreachable && (
          <ul className="bg-[var(--panel)] rounded-xl border border-[var(--line)] divide-y divide-[var(--line)]" aria-label={t('statusPage.parts', { product: BRAND_NAME })}>
            {status.components.map(c => (
              <li key={c.id} className="flex items-start justify-between gap-4 p-4">
                <div>
                  <p className="font-medium">{c.name}</p>
                  <p className="text-sm text-[var(--text)]">{c.detail}</p>
                </div>
                <span className={`shrink-0 rounded-md px-2.5 py-1 text-xs font-semibold ${STATE_STYLE[c.state]}`}>{CONFIGURATION_ONLY.has(c.id) && c.state === 'operational' ? t('statusPage.setUpNotLiveTested') : STATE_LABEL[c.state]}</span>
              </li>
            ))}
          </ul>
        )}

        <div className="flex items-center justify-between text-sm text-[var(--text)]">
          <button
            type="button"
            onClick={() => setCheck(n => n + 1)}
            className="underline text-[var(--text)] font-medium min-h-11 px-2 inline-flex items-center"
          >
            {t('statusPage.checkAgain')}
          </button>
          <a
            href="/"
            className="underline text-[var(--text)] font-medium min-h-11 px-2 inline-flex items-center"
          >
            {t('statusPage.back', { product: BRAND_NAME })}
          </a>
        </div>
      </div>
    </main>
  );
}
