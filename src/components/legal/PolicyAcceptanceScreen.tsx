import React, { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { onboardingText } from '../../lib/i18n/onboardingTranslations';
import { directionOf, type UiLanguageTag } from '../../lib/i18n/useUiLanguage';
import { createRetryableLazy } from '../../lib/lazyWithRetry';
import { LazyOverlayBoundary } from '../ui/LazyOverlayBoundary';
import { BRAND_NAME } from '../../config/brand';
import { startupWords } from '../../locales/areas/startup';
import { useArea } from '../../locales/useArea';

const LegalModal = createRetryableLazy(() => import('./LegalModal'));

interface PolicyAcceptanceScreenProps {
  language: UiLanguageTag;
  /** Saves the acceptance on the account; rejects when it could not be saved. */
  onAccept: () => Promise<void>;
  onSignOut: () => void;
}

/**
 * Shown after sign-in when the account has not accepted the current Terms and Privacy Policy:
 * people who signed up with Google or Microsoft, accounts created before acceptance was recorded,
 * and everyone after the policy version changes (src/lib/legal/policy.ts).
 */
export function PolicyAcceptanceScreen({ language, onAccept, onSignOut }: PolicyAcceptanceScreenProps) {
  const words = useArea(startupWords);
  const t = (key: Parameters<typeof onboardingText>[0]) => onboardingText(key, language);
  const [agreed, setAgreed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [legalTab, setLegalTab] = useState<'terms' | 'privacy'>('terms');
  const [legalOpen, setLegalOpen] = useState(false);
  const openLegal = (tab: 'terms' | 'privacy') => { setLegalTab(tab); setLegalOpen(true); };

  const accept = async () => {
    if (saving) return;
    if (!agreed) { setError(t('auth.agree.required')); return; }
    setSaving(true);
    setError('');
    try {
      await onAccept();
    } catch {
      setError(t('policy.gate.error'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <main lang={language} dir={directionOf(language)} className="min-h-[100dvh] flex items-center justify-center bg-[var(--surface)] p-4" aria-labelledby="policy-gate-title">
      <div className="w-full max-w-lg bg-[var(--panel)] border border-[var(--line)] rounded-2xl p-6 sm:p-8 shadow-sm">
        <ShieldCheck size={28} aria-hidden="true" className="text-[var(--text)]" />
        <h1 id="policy-gate-title" className="mt-4 text-2xl font-bold text-[var(--text)]">{t('policy.gate.title')}</h1>
        <p className="mt-2 text-sm text-[var(--muted)] leading-relaxed">{t('policy.gate.body')}</p>
        <p className="mt-1 text-xs text-[var(--muted)]">{BRAND_NAME}</p>

        <div className="mt-5 flex items-start gap-2.5">
          <input
            id="policy-gate-agree"
            type="checkbox"
            checked={agreed}
            onChange={(e) => { setAgreed(e.target.checked); setError(''); }}
            className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--brass)]"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'policy-gate-error' : undefined}
          />
          <label htmlFor="policy-gate-agree" className="text-sm text-[var(--muted)] leading-snug">
            {t('auth.agree.prefix')}{' '}
            <button type="button" onClick={() => openLegal('terms')} className="font-semibold text-[var(--text)] underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] rounded-sm">{t('auth.terms')}</button>{' '}
            {t('auth.agree.and')}{' '}
            <button type="button" onClick={() => openLegal('privacy')} className="font-semibold text-[var(--text)] underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] rounded-sm">{t('auth.privacy')}</button>.
          </label>
        </div>
        {error && <p id="policy-gate-error" role="alert" className="mt-2 text-xs text-[var(--neg)]">{error}</p>}

        <div className="mt-6 flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            onClick={accept}
            disabled={saving}
            aria-busy={saving || undefined}
            className="btn-primary min-h-11 flex-1 text-sm font-bold focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2"
          >
            {saving ? t('policy.gate.saving') : t('policy.gate.accept')}
          </button>
          <button
            type="button"
            onClick={onSignOut}
            disabled={saving}
            aria-busy={saving || undefined}
            className="btn-tonal min-h-11 text-sm font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 disabled:opacity-50"
          >
            {t('policy.gate.signout')}
          </button>
        </div>
      </div>

      {legalOpen && (
        <LazyOverlayBoundary label={words('policyAcceptanceScreen.legalPolicy')} onDismiss={() => setLegalOpen(false)} onRetry={() => setLegalOpen(true)}>
          <LegalModal isOpen onClose={() => setLegalOpen(false)} initialTab={legalTab} />
        </LazyOverlayBoundary>
      )}
    </main>
  );
}
