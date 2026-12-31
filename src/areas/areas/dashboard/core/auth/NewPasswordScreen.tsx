import React, { useId, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { MIN_PASSWORD_LENGTH, passwordProblemCode } from '../../lib/passwordPolicy';
import { onboardingText, onboardingTextWith } from '../../lib/i18n/onboardingTranslations';
import { directionOf, useUiLanguage } from '../../lib/i18n/useUiLanguage';
import { FilledText } from '../../components/onboarding/FilledText';

/**
 * After a password-reset link (Y-31): the person is signed in by the link and chooses a new
 * password here, typed twice, under the same rules as sign-up, before the app opens.
 *
 * AI12-N10-01 (#838): this is one of the first screens a new person can reach, so its words and its
 * password refusals follow the selected UI language too. The address it shows is isolated, not
 * translated.
 */
export default function NewPasswordScreen({ email, onSave, onSignOut }: { email: string; onSave: (password: string) => Promise<void>; onSignOut: () => void }) {
  const language = useUiLanguage();
  const t = (key: Parameters<typeof onboardingText>[0]) => onboardingText(key, language);
  const id = useId();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const code = passwordProblemCode(password, email);
    // Both languages fill {min}: English keeps the exact sentence it always showed.
    const problem = code
      ? onboardingTextWith(`signIn.${code}` as 'signIn.tooShort', language, { min: MIN_PASSWORD_LENGTH })
      : password !== again
        ? t('signIn.mismatch')
        : null;
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError('');
    try {
      await onSave(password);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('signIn.notSaved'));
    } finally {
      setBusy(false);
    }
  };

  const field = 'w-full min-h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]';
  return (
    <main className="min-h-screen flex items-center justify-center bg-[var(--surface)] p-6">
      <form onSubmit={submit} lang={language} dir={directionOf(language)} className="w-full max-w-sm space-y-4 bg-[var(--panel)] border border-[var(--line)] rounded-2xl p-6 shadow-sm" aria-labelledby={`${id}-title`}>
        <h1 id={`${id}-title`} className="text-lg font-semibold text-[var(--text)] flex items-center gap-2"><KeyRound aria-hidden="true" className="w-5 h-5" /> {t('signIn.new.heading')}</h1>
        <p className="text-sm text-[var(--muted)]"><FilledText
          template={t('signIn.new.for')}
          values={{ email: email || t('signIn.new.yourAccount'), min: MIN_PASSWORD_LENGTH }} /></p>
        <div className="space-y-1">
          <label htmlFor={`${id}-new`} className="block text-xs font-medium text-[var(--text)]">{t('signIn.new.field')}</label>
          <input id={`${id}-new`} type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} dir="ltr" />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-again`} className="block text-xs font-medium text-[var(--text)]">{t('signIn.new.again')}</label>
          <input id={`${id}-again`} type="password" autoComplete="new-password" value={again} onChange={e => setAgain(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} dir="ltr" />
        </div>
        {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}
        <button type="submit" disabled={busy} aria-busy={busy || undefined} className="w-full min-h-11 rounded-lg bg-[var(--contrast-bg)] text-[var(--contrast-fg)] font-semibold disabled:opacity-50">{busy ? t('signIn.new.saving') : t('signIn.new.save')}</button>
        <button type="button" onClick={onSignOut} disabled={busy} aria-busy={busy || undefined} className="w-full min-h-11 rounded-lg text-sm text-[var(--muted)] underline underline-offset-2 hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:opacity-50">{t('signIn.new.signOut')}</button>
      </form>
    </main>
  );
}
