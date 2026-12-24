import React, { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { TwoStepLoginSettings } from '../../components/platform/settings/SecuritySettings';
import { signInWords } from '../../locales/areas/sign-in';
import { useArea } from '../../locales/useArea';

/**
 * Shown instead of the books when a workspace this person belongs to requires two-step login and
 * this session has not passed it (Y-30): which workspaces, the authenticator setup, and Continue
 * once it is set up (the setup signs the session in with the code).
 */
export default function TwoStepSetupScreen({ workspaces, onContinue, onSignOut }: {
  workspaces: Array<{ id: string; name: string }>;
  onContinue: () => void;
  onSignOut: () => void;
}) {
  const t = useArea(signInWords);
  const [codesPending, setCodesPending] = useState(false);
  const names = workspaces.map(w => w.name || 'A workspace');
  const list = names.length <= 1 ? names[0] || t('twoStepSetupScreen.workspaceYouBelong') : t('twoStepSetupScreen.and', { names: names.slice(0, -1).join(', '), names2: names[names.length - 1] });
  return (
    <main className="min-h-[100dvh] bg-[var(--ink)] text-[var(--text)] flex items-start justify-center p-4 sm:p-10">
      <div className="w-full max-w-xl space-y-5">
        <div className="space-y-2">
          <h1 className="text-2xl font-black flex items-center gap-2"><ShieldCheck aria-hidden="true" className="w-6 h-6" /> {t('twoStepSetupScreen.setUpTwoStepLogin')}</h1>
          <p className="text-sm text-[var(--muted)]">
            {names.length > 1 ? t('twoStepSetupScreen.requireTwoStepLoginAdd', { list }) : t('twoStepSetupScreen.requiresTwoStepLoginAdd', { list })}
          </p>
        </div>
        <TwoStepLoginSettings onRecoveryCodesPending={setCodesPending} />
        <div className="flex flex-wrap gap-3">
          <button type="button" onClick={onContinue} disabled={codesPending} title={codesPending ? t('twoStepSetupScreen.saveYourRecoveryCodesFirst') : undefined} className="min-h-11 px-5 rounded-xl bg-[var(--text)] text-[var(--ink)] font-bold disabled:opacity-50">{t('twoStepSetupScreen.continue')}</button>
          <button type="button" onClick={onSignOut} className="min-h-11 px-5 rounded-xl border border-[var(--line)]">{t('twoStepSetupScreen.signOut')}</button>
        </div>
      </div>
    </main>
  );
}
