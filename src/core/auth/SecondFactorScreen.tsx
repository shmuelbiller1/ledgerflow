import React, { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { signInWords } from '../../locales/areas/sign-in';
import { useArea } from '../../locales/useArea';

interface SecondFactorScreenProps {
  onVerify: (code: string) => Promise<void>;
  onCancel: () => void;
  /** L-85: uses a recovery code (removes the authenticator); resolves with the error message, or '' when it worked */
  onRecover?: (code: string) => Promise<string>;
}

/** The code step of two-step login, shown after the password when the account has an authenticator app. */
export function SecondFactorScreen({ onVerify, onCancel, onRecover }: SecondFactorScreenProps) {
  const t = useArea(signInWords);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState('');

  const recover = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onRecover || recoveryCode.trim().length < 10 || busy) return;
    setBusy(true);
    setError(null);
    const problem = await onRecover(recoveryCode.trim());
    setBusy(false);
    if (problem) setError(problem);
  };

  if (recovering) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-[var(--surface)] p-6" aria-label={t('secondFactorScreen.useRecoveryCode')}>
        <form onSubmit={recover} className="w-full max-w-sm bg-[var(--panel)] border border-[var(--line)] rounded-2xl shadow-sm p-8 space-y-5">
          <div className="flex items-center gap-3">
            <ShieldCheck className="w-6 h-6 text-[var(--pos)]" aria-hidden="true" />
            <h1 className="text-lg font-semibold text-[var(--text)]">{t('secondFactorScreen.useRecoveryCode')}</h1>
          </div>
          <p className="text-sm text-[var(--muted)]">{t('secondFactorScreen.enterOneRecoveryCodesYou')}</p>
          <div className="space-y-1.5">
            <label htmlFor="recovery-code" className="block text-xs font-medium text-[var(--text)]">{t('secondFactorScreen.recoveryCode')}</label>
            <input id="recovery-code" type="text" autoComplete="off" spellCheck={false} maxLength={20} value={recoveryCode}
              onChange={e => setRecoveryCode(e.target.value)} aria-invalid={error ? true : undefined} aria-describedby={error ? 'recovery-error' : undefined}
              className="input-field w-full rounded-lg border border-[var(--line)] px-3 py-2.5 text-center font-mono text-lg text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-[var(--pos)]/30" />
            {error && <p id="recovery-error" role="alert" className="text-xs text-[var(--neg)]">{error}</p>}
          </div>
          <button type="submit" disabled={busy || recoveryCode.trim().length < 10} aria-busy={busy || undefined} className="w-full rounded-lg bg-[var(--contrast-bg)] px-4 py-2.5 text-sm font-medium text-[var(--contrast-fg)] disabled:opacity-50">
            {busy ? t('secondFactorScreen.checking') : t('secondFactorScreen.useCode')}
          </button>
          <button type="button" onClick={() => { setRecovering(false); setError(null); }} className="w-full text-sm text-[var(--muted)] underline underline-offset-2">
            {t('secondFactorScreen.backAuthenticatorCode')}
          </button>
        </form>
      </main>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (code.length !== 6 || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onVerify(code);
    } catch {
      setError(t('secondFactorScreen.codeDidNotWorkEnter'));
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="min-h-screen flex items-center justify-center bg-[var(--surface)] p-6" aria-label={t('secondFactorScreen.twoStepVerification')}>
      <form onSubmit={submit} className="w-full max-w-sm bg-[var(--panel)] border border-[var(--line)] rounded-2xl shadow-sm p-8 space-y-5">
        <div className="flex items-center gap-3">
          <ShieldCheck className="w-6 h-6 text-[var(--pos)]" aria-hidden="true" />
          <h1 className="text-lg font-semibold text-[var(--text)]">{t('secondFactorScreen.twoStepVerification')}</h1>
        </div>
        <p className="text-sm text-[var(--muted)]">{t('secondFactorScreen.enter6DigitCodeFrom')}</p>
        <div className="space-y-1.5">
          <label htmlFor="second-factor-code" className="block text-xs font-medium text-[var(--text)]">{t('secondFactorScreen.code')}</label>
          <input
            id="second-factor-code"
            name="code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={9}
            value={code}
            onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'second-factor-error' : undefined}
            className="input-field w-full rounded-lg border border-[var(--line)] px-3 py-2.5 text-center text-lg tracking-[0.4em] tabular-nums text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-[var(--pos)]/30"
          />
          {error && <p id="second-factor-error" role="alert" className="text-xs text-[var(--neg)]">{error}</p>}
        </div>
        <button
          type="submit"
          disabled={busy || code.length !== 6}
          aria-busy={busy || undefined}
          className="w-full rounded-lg bg-[var(--contrast-bg)] px-4 py-2.5 text-sm font-medium text-[var(--contrast-fg)] disabled:opacity-50"
        >
          {busy ? t('secondFactorScreen.checking') : t('secondFactorScreen.verify')}
        </button>
        {onRecover && (
          <button type="button" onClick={() => { setRecovering(true); setError(null); }} className="w-full text-sm text-[var(--muted)] underline underline-offset-2">
            {t('secondFactorScreen.lostYourPhoneUseRecovery')}
          </button>
        )}
        <button type="button" onClick={onCancel} className="w-full text-sm text-[var(--muted)] underline underline-offset-2">
          {t('secondFactorScreen.useDifferentAccount')}
        </button>
      </form>
    </main>
  );
}
