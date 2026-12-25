import React, { useId, useState } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useArea } from '../../locales/useArea';
import { useUiLanguage } from '../../lib/i18n/useUiLanguage';
import { setupEmails } from '../../locales/areas/setup-emails';
import { runNamedCommand } from '../../lib/commandByName';
import { setupEmailChoice, type SetupEmailChoice } from '../../lib/onboardingEmails';
import { isMenuLanguage, languageEndonym, localized, MENU_LANGUAGES, type Language } from '../../locales/config';

/** #1223: the owner's own choice to get the setup emails for these books. Kept on their profile; off until they ask. */
export default function SetupEmailsSwitch() {
  const t = useArea(setupEmails);
  const id = useId();
  const uid = useAuthStore(s => s.user?.uid);
  const profile = useAuthStore(s => s.userProfile);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const uiLanguage = useUiLanguage();
  const [saved, setSaved] = useState<{ on: boolean; language: Language } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);

  if (!uid || !workspace?.id) return null;
  if (workspace.uid !== uid) return <p className="text-sm text-[var(--muted)]">{t('ownerOnly')}</p>;

  const stored = setupEmailChoice(profile, workspace.id);
  const now = saved ?? { on: stored !== null, language: stored?.language ?? uiLanguage };

  const save = async (next: { on: boolean; language: Language }) => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await runNamedCommand('user.preferences', { setupEmails: { workspaceId: workspace.id, ...next } });
      setSaved(next);
      // the profile is read once at sign-in: coming back to this page must show what was saved here
      const current = useAuthStore.getState().userProfile;
      if (current?.uid === uid) {
        const others = Object.fromEntries(Object.entries((current as { setupEmails?: Record<string, SetupEmailChoice> }).setupEmails || {}).filter(([key]) => key !== workspace.id));
        const own = next.on ? { [workspace.id]: { since: stored?.since ?? new Date().toISOString(), language: next.language } } : {};
        useAuthStore.setState({ userProfile: { ...current, setupEmails: { ...others, ...own } } as typeof current });
      }
      setMessage({ text: next.on ? t('saved') : t('savedOff'), failed: false });
    } catch {
      setMessage({ text: t('failed'), failed: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <label className="flex items-center gap-2 min-h-11 text-sm font-medium text-[var(--text)]">
        <input type="checkbox" checked={now.on} disabled={busy} onChange={e => void save({ ...now, on: e.target.checked })} />
        {t('on')}
      </label>
      <p className="text-sm text-[var(--muted)]">{t('what')}</p>
      {now.on && (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={id} className="text-sm text-[var(--text)]">{t('language')}</label>
          <select id={id} className="input-field min-h-11 w-auto" value={now.language} disabled={busy} onChange={e => { if (isMenuLanguage(e.target.value)) void save({ on: true, language: e.target.value }); }}>
            {MENU_LANGUAGES.map(code => <option key={code} value={code}>{localized({ en: t('english'), he: t('hebrew'), es: languageEndonym('es') }, code)}</option>)}
          </select>
        </div>
      )}
      {message && <p role={message.failed ? 'alert' : 'status'} className="text-sm text-[var(--text)]">{message.text}</p>}
    </div>
  );
}
