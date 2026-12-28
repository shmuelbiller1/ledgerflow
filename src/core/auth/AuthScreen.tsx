import React, { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { LogIn, ShieldCheck, Mail, UserPlus, KeyRound } from 'lucide-react';
import { microsoftSignInEnabled, passkeysSupported, signInWithMicrosoft } from '../../lib/db/auth';
import { useBillingStore } from '../../modules/billing/BillingService';
import AsyncButton from '../../components/ui/AsyncButton';
import { toast } from 'sonner';
import { MIN_PASSWORD_LENGTH, passwordProblemCode } from '../../lib/passwordPolicy';
import { fillOnboarding, onboardingText, onboardingTextWith, EXAMPLE_EMAIL } from '../../lib/i18n/onboardingTranslations';
import { directionOf, type UiLanguageTag } from '../../lib/i18n/useUiLanguage';
import { createRetryableLazy } from '../../lib/lazyWithRetry';
import { LazyOverlayBoundary } from '../../components/ui/LazyOverlayBoundary';

import { BRAND, BRAND_NAME } from '../../config/brand';
const LegalModal = createRetryableLazy(() => import('../../components/legal/LegalModal'));

interface AuthScreenProps {
  onLogin: () => void;
  onEmailLogin: (email: string, pass: string) => Promise<void>;
  onEmailSignup: (email: string, pass: string) => Promise<void>;
  onPasswordReset: (email: string) => Promise<void>;
  onGuest: () => void;
  /** CC-12: sign in with a passkey; the button shows only where the browser supports passkeys */
  onPasskeyLogin?: () => Promise<void>;
  /** whether to offer "Continue with Microsoft"; by default the build's VITE_MICROSOFT_SIGNIN setting */
  microsoftSignIn?: boolean;
  language: UiLanguageTag;
}

/**
 * Sign-in, registration, guest entry, and password-reset screen with lazy legal policy modal.
 *
 * AI12-N10-01 (#838): the copy, the accessible names and the password errors follow the selected UI
 * language, and the screen sets its own `lang`/`dir` so a Hebrew reader sees a Hebrew, right-to-left
 * form rather than English inside an RTL page. What the person types (their address) and the brand
 * name are not translated. English keeps every word and accessible name it had.
 */
export function AuthScreen({ onLogin, onEmailLogin, onEmailSignup, onPasswordReset, onGuest, onPasskeyLogin, microsoftSignIn = microsoftSignInEnabled(), language }: AuthScreenProps) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [isRegistering, setIsRegistering] = useState(false);
  const [legalModalOpen, setLegalModalOpen] = useState(false);
  const [legalTab, setLegalTab] = useState<'terms' | 'privacy'>('terms');
  const [agreed, setAgreed] = useState(false);
  const [agreeError, setAgreeError] = useState('');

  const registrationAllowed = useBillingStore(state => state.registrationAllowed);
  const maxRegistrationLimit = useBillingStore(state => state.maxRegistrationLimit);
  const totalSystemUsers = useBillingStore(state => state.totalSystemUsers);

  const t = (key: Parameters<typeof onboardingText>[0]) => onboardingText(key, language);

  const handleGoogleLogin = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await onLogin();
    } finally {
      setIsSubmitting(false);
    }
  };

  /** true when the browser is on its way to Microsoft; false when it could not start (the person is told why) */
  const handleMicrosoftLogin = async (): Promise<boolean> => {
    if (isSubmitting) return false;
    setIsSubmitting(true);
    try {
      await signInWithMicrosoft();
      return true;
    } catch (err) {
      const own = err instanceof Error && err.message ? err.message : '';
      toast.error(own || t('auth.error.microsoft'));
      return false;
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEmailAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting || !email || !password) return;
    // Y-31: the same password rules as a reset
    const weak = isRegistering ? passwordProblemCode(password, email) : null;
    if (weak) {
      // The table is the one place the sentence lives; the code says which refusal it was.
      // Both languages fill {min}: English must keep the exact sentence it always showed.
      const code = `signIn.${weak}` as 'signIn.tooShort';
      setPasswordError(onboardingTextWith(code, language, { min: MIN_PASSWORD_LENGTH }));
      return;
    }
    setPasswordError('');
    // The sign-up records acceptance of the current Terms and Privacy Policy, so it needs the tick.
    if (isRegistering && !agreed) {
      setAgreeError(t('auth.agree.required'));
      return;
    }
    setIsSubmitting(true);
    try {
      if (isRegistering) {
        await onEmailSignup(email, password);
      } else {
        await onEmailLogin(email, password);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePasswordReset = async () => {
    if (isSubmitting) return;
    if (!email) {
      toast.error(t('auth.error.needEmail'));
      return;
    }
    setIsSubmitting(true);
    try {
      await onPasswordReset(email);
    } finally {
      setIsSubmitting(false);
    }
  };

  const passwordRule = onboardingText('auth.signInRule', language);

  return (
    <main lang={language} dir={directionOf(language)} className="min-h-screen grid lg:grid-cols-2 bg-[var(--surface)]" aria-label={t('auth.page')}>
      {/* Left visual: 100% offline-first self-contained architectural ledger backdrop */}
      <section className="relative hidden w-full h-full lg:flex flex-col justify-between p-12 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] overflow-hidden" aria-hidden="true">
        {/* Subtle decorative geometric coordinate grid */}
        <div className="absolute inset-0 opacity-[0.07] pointer-events-none" style={{
          backgroundImage: `linear-gradient(var(--muted) 1px, transparent 1px), linear-gradient(90deg, var(--muted) 1px, transparent 1px)`,
          backgroundSize: '48px 48px'
        }} />
        <div className="absolute -top-32 -left-32 w-96 h-96 bg-[var(--brass)]/20 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -bottom-32 -right-32 w-96 h-96 bg-[var(--muted)]/15 rounded-full blur-3xl pointer-events-none" />

        <div className="relative z-10 flex items-center gap-2.5">
          <div className="w-10 h-10 bg-[var(--contrast-fg)]/10 border border-[var(--contrast-fg)]/20 flex items-center justify-center rounded-xl shadow-lg">
            <ShieldCheck size={20} className="text-[var(--contrast-fg)]" />
          </div>
          <span className="font-display font-extrabold text-xl tracking-tight text-[var(--contrast-fg)]">{BRAND_NAME}</span>
        </div>

        <div className="relative z-10 max-w-md my-auto py-12">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[var(--brass)]/20 border border-[var(--contrast-fg)]/25 text-[var(--contrast-fg)] text-xs font-semibold tracking-wide mb-6">
            {t('auth.badge')}
          </div>
          <h1 className="font-display font-black text-4xl leading-[1.15] tracking-tight mb-6 text-[var(--contrast-fg)]">
            {t('auth.hero.title')}
          </h1>
          <p className="text-[var(--contrast-fg)]/75 text-sm leading-relaxed font-normal">
            {t('auth.hero.body')}
          </p>
        </div>

        <div className="relative z-10 font-mono text-xs font-bold text-[var(--contrast-fg)]/70 tracking-[0.2em] uppercase">
          {t('auth.hero.footer')}
        </div>
      </section>

      {/* Right Form */}
      <section className="flex items-center justify-center p-8 xs:p-12 relative overflow-hidden bg-[var(--panel)]" aria-label={isRegistering ? t('auth.section.register') : t('auth.section.signin')}>
        <div className="absolute inset-0 technical-grid opacity-[0.03] lg:hidden" />
        
        <div className="w-full max-w-sm relative z-10">
          <AnimatePresence mode="wait">
            <motion.div
              key={isRegistering ? "register" : "signin"}
              initial={{ opacity: 0, x: isRegistering ? 10 : -10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: isRegistering ? -10 : 10 }}
            >
              <header className="lg:hidden flex items-center gap-2.5 mb-8">
                <div className="w-10 h-10 bg-[var(--text)] flex items-center justify-center rounded-xl shadow-lg">
                  <ShieldCheck size={20} className="text-[var(--ink)]" />
                </div>
                <span className="font-display font-extrabold text-xl text-[var(--text)] tracking-tight">{BRAND_NAME}</span>
              </header>
              
              <h2 className="font-display font-extrabold text-4xl tracking-tight text-[var(--text)] mb-2">
                {isRegistering ? t('auth.title.register') : t('auth.title.signin')}
              </h2>
              <p className="text-[var(--muted)] text-sm font-medium mb-8">
                {isRegistering ? t('auth.subtitle.register') : t('auth.subtitle.signin')}
              </p>

              <form onSubmit={handleEmailAction} className="flex flex-col gap-4" aria-label={isRegistering ? t('auth.form.register') : t('auth.form.signin')}>
                {isRegistering && !registrationAllowed && (
                  <div className="p-4 bg-[var(--warn-soft)] border border-[var(--warn-line)] rounded-xl text-[var(--warn)] text-xs font-semibold leading-relaxed mb-2 shadow-sm">
                    <p className="font-bold flex items-center gap-1.5 uppercase text-xs tracking-wider text-[var(--warn)]">{t('auth.limit.title')}</p>
                    <p className="mt-1">{fillOnboarding(
                      t('auth.limit.body'),
                      { limit: maxRegistrationLimit, total: totalSystemUsers, support: BRAND.supportEmail })}</p>
                  </div>
                )}

                <div>
                  <label htmlFor="auth-email-input" className="block text-xs font-bold text-[var(--muted)] uppercase tracking-wider mb-2">{t('auth.label.email')}</label>
                  <input
                    id="auth-email-input"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={isRegistering && !registrationAllowed}
                    className="input-field w-full h-12 px-4 rounded-xl border border-[var(--line)] focus:border-[var(--text)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text)] focus-visible:ring-offset-2 transition-all disabled:opacity-40"
                    placeholder={EXAMPLE_EMAIL}
                    dir="ltr"
                    required
                    aria-label={t('auth.aria.emailAddress')}
                  />
                </div>
                <div>
                  <label htmlFor="auth-password-input" className="block text-xs font-bold text-[var(--muted)] uppercase tracking-wider mb-2">{t('auth.label.signInField')}</label>
                  <input
                    id="auth-password-input"
                    type="password"
                    value={password}
                    onChange={(e) => { setPassword(e.target.value); setPasswordError(''); }}
                    disabled={isRegistering && !registrationAllowed}
                    className="input-field w-full h-12 px-4 rounded-xl border border-[var(--line)] focus:border-[var(--text)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text)] focus-visible:ring-offset-2 transition-all disabled:opacity-40"
                    placeholder="••••••••"
                    dir="ltr"
                    required
                    aria-label={t('auth.aria.signInField')}
                    autoComplete={isRegistering ? 'new-password' : 'current-password'}
                    aria-invalid={passwordError ? true : undefined}
                    aria-describedby={passwordError ? 'auth-password-error' : isRegistering ? 'auth-password-rule' : undefined}
                  />
                  {isRegistering && !passwordError && <p id="auth-password-rule" className="mt-1 text-xs text-[var(--muted)]">{fillOnboarding(passwordRule, { min: MIN_PASSWORD_LENGTH })}</p>}
                  {passwordError && <p id="auth-password-error" role="alert" className="mt-1 text-xs text-[var(--neg)]">{passwordError}</p>}
                </div>
                
                {isRegistering && (
                  <div>
                    <div className="flex items-start gap-2.5">
                      <input
                        id="auth-agree-input"
                        type="checkbox"
                        checked={agreed}
                        onChange={(e) => { setAgreed(e.target.checked); setAgreeError(''); }}
                        disabled={!registrationAllowed}
                        className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--brass)]"
                        aria-invalid={agreeError ? true : undefined}
                        aria-describedby={agreeError ? 'auth-agree-error' : undefined}
                      />
                      <label htmlFor="auth-agree-input" className="text-sm text-[var(--muted)] leading-snug">
                        {t('auth.agree.prefix')}{' '}
                        <button type="button" onClick={() => { setLegalTab('terms'); setLegalModalOpen(true); }} className="font-semibold text-[var(--text)] underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] rounded-sm">{t('auth.terms')}</button>{' '}
                        {t('auth.agree.and')}{' '}
                        <button type="button" onClick={() => { setLegalTab('privacy'); setLegalModalOpen(true); }} className="font-semibold text-[var(--text)] underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] rounded-sm">{t('auth.privacy')}</button>.
                      </label>
                    </div>
                    {agreeError && <p id="auth-agree-error" role="alert" className="mt-1 text-xs text-[var(--neg)]">{agreeError}</p>}
                  </div>
                )}

                <AsyncButton 
                  type="submit"
                  role="button"
                  disabled={isSubmitting || (isRegistering && !registrationAllowed)}
                  loading={isSubmitting}
                  loadingText={isRegistering ? t('auth.loading.register') : t('auth.loading.signin')}
                  className="btn-primary w-full h-12 mt-2 bg-[var(--text)] hover:bg-[var(--brass)] hover:text-[var(--on-brass)] text-[var(--ink)] rounded-xl font-bold text-sm tracking-wide flex items-center justify-center gap-3 transition-all disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text)] focus-visible:ring-offset-2"
                >
                  {isRegistering ? <UserPlus size={18} aria-hidden="true" /> : <Mail size={18} aria-hidden="true" />}
                  {isRegistering ? t('auth.submit.register') : t('auth.submit.signin')}
                </AsyncButton>

                {!isRegistering && (
                  <button
                    type="button"
                    onClick={handlePasswordReset}
                    disabled={isSubmitting}
                    aria-busy={isSubmitting || undefined}
                    className="mt-4 inline-flex min-h-11 items-center rounded-sm text-xs font-semibold text-[var(--muted)] underline underline-offset-2 hover:text-[var(--text)] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2"
                  >
                    {isSubmitting ? t('auth.loading.reset') : t('auth.forgot')}
                  </button>
                )}
              </form>

              <div className="relative my-6 text-center" aria-hidden="true">
                <div className="absolute inset-0 flex items-center"><div className="w-full border-t border-[var(--line)]"></div></div>
                <div className="relative"><span className="bg-[var(--panel)] px-4 text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{t('auth.or')}</span></div>
              </div>

              <div className="flex flex-col gap-3">
                <AsyncButton 
                  onClick={handleGoogleLogin}
                  type="button"
                  role="button"
                  variant="secondary"
                  loadingText={t('auth.connecting')}
                  className="btn-tonal h-12 bg-[var(--panel)] hover:bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--brass)] text-[var(--text)] rounded-xl font-bold text-sm tracking-wide flex items-center justify-center gap-3 transition-all shadow-sm disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2"
                  aria-label={t('auth.aria.google')}
                >
                  <LogIn size={18} className="text-[var(--brass)]" aria-hidden="true" />
                  {t('auth.google')}
                </AsyncButton>

                {microsoftSignIn && (
                  <AsyncButton
                    onClick={handleMicrosoftLogin}
                    type="button"
                    role="button"
                    variant="secondary"
                    loadingText={t('auth.connecting')}
                    className="btn-tonal h-12 bg-[var(--panel)] hover:bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--brass)] text-[var(--text)] rounded-xl font-bold text-sm tracking-wide flex items-center justify-center gap-3 transition-all shadow-sm disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2"
                  >
                    <svg width="18" height="18" viewBox="0 0 21 21" aria-hidden="true"><rect x="1" y="1" width="9" height="9" fill="var(--muted)" /><rect x="11" y="1" width="9" height="9" fill="var(--muted)" /><rect x="1" y="11" width="9" height="9" fill="var(--muted)" /><rect x="11" y="11" width="9" height="9" fill="var(--muted)" /></svg>
                    {t('auth.microsoft')}
                  </AsyncButton>
                )}

                {onPasskeyLogin && !isRegistering && passkeysSupported() && (
                  <AsyncButton
                    onClick={onPasskeyLogin}
                    type="button"
                    role="button"
                    variant="secondary"
                    loadingText={t('auth.deviceSignIn.waiting')}
                    className="btn-tonal h-12 bg-[var(--panel)] hover:bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--brass)] text-[var(--text)] rounded-xl font-bold text-sm tracking-wide flex items-center justify-center gap-3 transition-all shadow-sm disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2"
                  >
                    <KeyRound size={18} className="text-[var(--brass)]" aria-hidden="true" />
                    {t('auth.deviceSignIn')}
                  </AsyncButton>
                )}

                <button 
                  onClick={onGuest}
                  type="button"
                  disabled={isSubmitting}
                  aria-busy={isSubmitting || undefined}
                  className="btn-tonal h-12 border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--elevated)] hover:border-[var(--brass-line)] rounded-xl font-bold text-sm tracking-wide flex items-center justify-center transition-all disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text)] focus-visible:ring-offset-2"
                  aria-label={t('auth.aria.guest')}
                >
                  {t('auth.guest')}
                </button>
                {/* EU-I3: write one invoice without an account */}
                <a href="/make-invoice" className="h-11 text-[var(--text)] hover:text-[var(--brass-text)] rounded-xl font-semibold text-sm flex items-center justify-center underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text)] focus-visible:ring-offset-2">
                  {t('auth.freeInvoice')}
                </a>
              </div>

              <p className="mt-8 text-center text-sm font-medium text-[var(--muted)]">
                {isRegistering ? t('auth.haveAccount') : t('auth.noAccount')}{' '}
                <button 
                  type="button"
                  onClick={() => setIsRegistering(!isRegistering)} 
                  className="text-[var(--text)] font-bold hover:text-[var(--brass)] transition-colors underline decoration-2 underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--text)] focus-visible:ring-offset-2 rounded-sm"
                  aria-label={isRegistering ? t('auth.aria.switchSignin') : t('auth.aria.switchSignup')}
                >
                  {isRegistering ? t('auth.switch.signin') : t('auth.switch.signup')}
                </button>
              </p>

              <div className="mt-8 pt-4 border-t border-[var(--line)] flex items-center justify-center gap-4 text-xs text-[var(--muted)]">
                <button
                  type="button"
                  onClick={() => { setLegalTab('terms'); setLegalModalOpen(true); }}
                  className="inline-flex min-h-11 items-center rounded-sm hover:text-[var(--text)] underline underline-offset-2 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2"
                >
                  {t('auth.terms')}
                </button>
                <span>•</span>
                <button
                  type="button"
                  onClick={() => { setLegalTab('privacy'); setLegalModalOpen(true); }}
                  className="inline-flex min-h-11 items-center rounded-sm hover:text-[var(--text)] underline underline-offset-2 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2"
                >
                  {t('auth.privacy')}
                </button>
              </div>
            </motion.div>
          </AnimatePresence>
        </div>
      </section>

      {legalModalOpen && (
        <LazyOverlayBoundary
          label={t('auth.legalLabel')}
          onDismiss={() => setLegalModalOpen(false)}
          onRetry={() => setLegalModalOpen(true)}
        >
          <LegalModal
            isOpen={legalModalOpen}
            onClose={() => setLegalModalOpen(false)}
            initialTab={legalTab}
          />
        </LazyOverlayBoundary>
      )}
    </main>
  );
}
