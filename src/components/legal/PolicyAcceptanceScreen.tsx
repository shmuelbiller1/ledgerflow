import React, { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { onboardingText } from '../../lib/i18n/onboardingTranslations';
import { directionOf, type UiLanguageTag } from '../../lib/i18n/useUiLanguage';
import { createRetryableLazy } from '../../lib/lazyWithRetry';
import { LazyOverlayBoundary } from '../ui/LazyOverlayBoundary';
import { BRAND_NAME } from '../../config/brand';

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
  const t = (key: Parameters<typeof onboardingText>[0]) => onboardingText(key, language);
  const [agreed, setAgreed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [legalTab, setLegalTab] = useState<'terms' | 'privacy'>('terms');
  const [legalOpen, setLegalOpen] = useState(false);
  const openLegal = (tab: 'terms' | 'privacy') => { setLegalTab(tab); setLegalOpen(true); };

  const accept = async () => {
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
    <main lang={language} dir={directionOf(language)} className="min-h-[100dvh] flex items-center justify-center bg-[#F9F9F7] p-4" aria-labelledby="policy-gate-title">
      <div className="w-full max-w-lg bg-white border border-neutral-200 rounded-2xl p-6 sm:p-8 shadow-sm">
        <ShieldCheck size={28} aria-hidden="true" className="text-neutral-950" />
        <h1 id="policy-gate-title" className="mt-4 text-2xl font-bold text-neutral-950">{t('policy.gate.title')}</h1>
        <p className="mt-2 text-sm text-neutral-600 leading-relaxed">{t('policy.gate.body')}</p>
        <p className="mt-1 text-xs text-neutral-500">{BRAND_NAME}</p>

        <div className="mt-5 flex items-start gap-2.5">
          <input
            id="policy-gate-agree"
            type="checkbox"
            checked={agreed}
            onChange={(e) => { setAgreed(e.target.checked); setError(''); }}
            className="mt-0.5 h-5 w-5 shrink-0 accent-neutral-950"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'policy-gate-error' : undefined}
          />
          <label htmlFor="policy-gate-agree" className="text-sm text-neutral-600 leading-snug">
            {t('auth.agree.prefix')}{' '}
            <button type="button" onClick={() => openLegal('terms')} className="font-semibold text-neutral-950 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-950 rounded-sm">{t('auth.terms')}</button>{' '}
            {t('auth.agree.and')}{' '}
            <button type="button" onClick={() => openLegal('privacy')} className="font-semibold text-neutral-950 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-950 rounded-sm">{t('auth.privacy')}</button>.
          </label>
        </div>
        {error && <p id="policy-gate-error" role="alert" className="mt-2 text-xs text-red-700">{error}</p>}

        <div className="mt-6 flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            onClick={accept}
            disabled={saving}
            className="min-h-11 flex-1 px-4 rounded-xl bg-neutral-950 hover:bg-neutral-900 text-white text-sm font-bold disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-950 focus-visible:ring-offset-2"
          >
            {t('policy.gate.accept')}
          </button>
          <button
            type="button"
            onClick={onSignOut}
            className="min-h-11 px-4 rounded-xl border border-neutral-200 text-sm font-semibold text-neutral-600 hover:text-neutral-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-950 focus-visible:ring-offset-2"
          >
            {t('policy.gate.signout')}
          </button>
        </div>
      </div>

      {legalOpen && (
        <LazyOverlayBoundary label="Legal policy" onDismiss={() => setLegalOpen(false)} onRetry={() => setLegalOpen(true)}>
          <LegalModal isOpen onClose={() => setLegalOpen(false)} initialTab={legalTab} />
        </LazyOverlayBoundary>
      )}
    </main>
  );
}
