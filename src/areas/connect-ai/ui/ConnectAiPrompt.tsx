import { Sparkles, X } from 'lucide-react';
import { useUIStore } from '../../../stores/useUIStore';
import { connectAppWords } from '../../../locales/areas/connect-app';
import { useArea } from '../../../locales/useArea';
import { directionOf, useUiLanguage } from '../../../lib/i18n/useUiLanguage';
import { CONNECT_AI_SETTINGS_TAB } from './connectAi';
import { useConnectAiPrompt } from './useConnectAiPrompt';

/** A single line inside "Finish setting up". */
export function ConnectAiLine() {
  const t = useArea(connectAppWords);
  const language = useUiLanguage();
  const goToPage = useUIStore(state => state.goToPage);
  const { show, dismiss } = useConnectAiPrompt();
  if (!show) return null;
  return (
    <div lang={language} dir={directionOf(language)} className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-3">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold text-[var(--text)]">{t('prompt.lineTitle')}</h3>
        <p className="mt-0.5 text-xs text-[var(--muted)]">{t('prompt.lineBody')}</p>
      </div>
      <div className="flex items-center gap-1">
        <button type="button" onClick={() => goToPage({ tab: 'settings', sub: CONNECT_AI_SETTINGS_TAB })}
          className="btn-tonal min-h-11 text-xs">{t('prompt.lineAction')}</button>
        <button type="button" onClick={dismiss} aria-label={t('prompt.lineDismiss')} title={t('prompt.lineDismiss')}
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--panel)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

/** One card on Overview, until it is done or dismissed. */
export function ConnectAiCard() {
  const t = useArea(connectAppWords);
  const language = useUiLanguage();
  const goToPage = useUIStore(state => state.goToPage);
  const { show, dismiss } = useConnectAiPrompt();
  if (!show) return null;
  return (
    <section lang={language} dir={directionOf(language)} aria-labelledby="connect-ai-card-heading"
      className="min-w-0 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--brass-line)] bg-[var(--brass-soft)] text-[var(--brass-text)]" aria-hidden="true">
            <Sparkles size={17} />
          </span>
          <div className="min-w-0">
            <h2 id="connect-ai-card-heading" className="text-sm font-bold text-[var(--text)]">{t('prompt.cardTitle')}</h2>
            <p className="mt-1 max-w-3xl text-sm text-[var(--muted)]">{t('prompt.cardBody')}</p>
          </div>
        </div>
        <button type="button" onClick={dismiss} aria-label={t('prompt.cardDismiss')} title={t('prompt.cardDismiss')}
          className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--panel)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <button type="button" onClick={() => goToPage({ tab: 'settings', sub: CONNECT_AI_SETTINGS_TAB })}
        className="btn-primary mt-3 min-h-11 text-sm">{t('prompt.cardAction')}</button>
    </section>
  );
}
