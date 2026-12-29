import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { addPasskey, listPasskeys, MAX_PASSKEY_NAME, passkeyName, passkeysOff, passkeysSupported, removePasskey, renamePasskey, type PasskeyInfo } from '../../../lib/db/auth';
import InlineEdit from '../../ui/InlineEdit';
import { safeConfirm, formatDate } from '../../../lib/utils';
import AsyncButton from '../../ui/AsyncButton';
import { settingsAccessWords } from '../../../locales/areas/settings-access';
import { useArea } from '../../../locales/useArea';

/**
 * Passkeys (CC-12): sign in with the device's fingerprint, face or PIN. Personal to the account, like
 * two-step login. Adding one runs the browser's passkey prompt; removing one needs only a confirmation,
 * because the password (and any authenticator app) still works.
 */
export function PasskeySettings() {
  const uid = useAuthStore(s => s.user?.uid);
  const available = useAuthStore(s => Boolean(s.user && !s.user.isAnonymous && !s.isGuest));
  return <PasskeyPanel key={JSON.stringify([uid, available])} available={available} uid={uid} />;
}

function message(e: unknown, fallback: string): string {
  if (passkeysOff(e)) return settingsAccessWords.t('passkeySettings.passkeysNotTurnedSiteYet');
  return e instanceof Error && e.message ? e.message : fallback;
}

function PasskeyPanel({ available, uid }: { available: boolean; uid?: string }) {
  const t = useArea(settingsAccessWords);
  const [supported] = useState(passkeysSupported);
  const [passkeys, setPasskeys] = useState<PasskeyInfo[] | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const generation = useRef(0);
  const id = useId();
  const current = useCallback((version: number) => generation.current === version && useAuthStore.getState().user?.uid === uid, [uid]);

  const load = useCallback(async () => {
    const version = ++generation.current;
    try {
      const list = await listPasskeys();
      if (current(version)) { setPasskeys(list); setLoadFailed(false); }
    } catch (e) {
      if (current(version)) { setLoadFailed(true); setError(message(e, settingsAccessWords.t('passkeySettings.couldNotLoadYourPasskeys'))); }
    }
  }, [current]);

  useEffect(() => {
    const version = ++generation.current;
    if (available && supported) {
      void listPasskeys().then(list => { if (current(version)) setPasskeys(list); })
        .catch(e => { if (current(version)) { setLoadFailed(true); setError(message(e, settingsAccessWords.t('passkeySettings.couldNotLoadYourPasskeys'))); } });
    }
    return () => { generation.current = version + 1; };
  }, [available, supported, current]);

  const add = async () => {
    setError(''); setNotice('');
    try {
      const { named } = await addPasskey(name);
      setName('');
      if (named) setNotice(t('passkeySettings.passkeyAddedYouCanNow'));
      else setError(t('passkeySettings.passkeyAddedWorksButIts'));
    } catch (e) {
      setError(message(e, t('passkeySettings.passkeyWasNotAdded')));
      return;
    }
    await load();
  };

  const remove = async (passkey: PasskeyInfo) => {
    if (!safeConfirm(t('passkeySettings.removePasskeyYouCanStill', { name: passkey.name }))) return;
    setError(''); setNotice('');
    try {
      await removePasskey(passkey.id);
      setNotice(t('passkeySettings.removed', { name: passkey.name }));
      await load();
    } catch (e) {
      setError(message(e, t('passkeySettings.passkeyWasNotRemoved')));
    }
  };

  const status = !available ? t('passkeySettings.signManageYourPasskeys')
    : !supported ? t('passkeySettings.browserCannotUsePasskeys')
    : passkeys === null ? (loadFailed ? t('passkeySettings.yourPasskeysCouldNotBe') : t('passkeySettings.loadingYourPasskeys'))
    : passkeys.length ? (passkeys.length === 1 ? t('passkeySettings.1PasskeyCanSignAccount') : t('passkeySettings.passkeysCanSignAccount', { count: passkeys.length }))
    : t('passkeySettings.noPasskeysYet');
  const secondaryButtonClass = 'btn-tonal max-w-full';
  const primaryButtonClass = 'btn-primary max-w-full';
  return (
    <section aria-labelledby={`${id}-title`} className="p-6 bg-[var(--ink)] border border-[var(--line)] rounded-xl space-y-4 min-w-0">
      <h3 id={`${id}-title`} className="text-base font-black text-[var(--text)] uppercase tracking-tight">{t('passkeySettings.passkeys')}</h3>
      <p className="text-xs text-[var(--muted)]">{t('passkeySettings.signYourDevicesFingerprintFace')}</p>
      <p role="status" className="text-sm text-[var(--text)]">{status}</p>
      {error && <p role="alert" className="text-sm text-[var(--neg)] break-words">{error}</p>}
      {notice && <p role="status" className="text-sm text-[var(--pos)]">{notice}</p>}
      {available && supported && passkeys === null && loadFailed && <AsyncButton type="button" role="button" variant="secondary" className={secondaryButtonClass} onClick={() => { setError(''); return load(); }}>{t('accessReviewPanel.tryAgain')}</AsyncButton>}
      {available && supported && passkeys !== null && <>
        <ul className="space-y-3">{passkeys.map(p => <li key={p.id} className="flex flex-wrap items-center justify-between gap-3">
          <span className="min-w-0 break-words text-sm flex flex-wrap items-center gap-1">
            <InlineEdit value={p.name} label={t('passkeySettings.passkeyName')} validate={v => (passkeyName(String(v), '') ? null : t('passkeySettings.givePasskeyName'))}
              onSave={async next => { await renamePasskey(p.id, String(next)); setNotice(t('passkeySettings.renamed', { passkeyName: passkeyName(String(next)) })); await load(); }} />
            <span>{p.lastUsedAt ? t('passkeySettings.addedLastUsed', { createdAt: formatDate(p.createdAt.slice(0, 10)), lastUsedAt: formatDate(p.lastUsedAt.slice(0, 10)) }) : t('passkeySettings.added', { createdAt: formatDate(p.createdAt.slice(0, 10)) })}</span>
          </span>
          <AsyncButton type="button" role="button" variant="secondary" className={secondaryButtonClass} onClick={() => remove(p)}>{t('passkeySettings.remove', { name: p.name })}</AsyncButton>
        </li>)}</ul>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-0">
            <label htmlFor={`${id}-name`} className="block text-sm">{t('passkeySettings.nameOptional')}</label>
            <input id={`${id}-name`} type="text" value={name} maxLength={MAX_PASSKEY_NAME} placeholder={t('passkeySettings.eGWorkLaptop')} onChange={e => setName(e.target.value)}
              className="input-field min-h-11 w-full max-w-64 px-3 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-[var(--text)]" />
          </div>
          <AsyncButton type="button" role="button" variant="primary" className={primaryButtonClass} loadingText={t('passkeySettings.waitingYourPasskey')} onClick={add}>{t('passkeySettings.addPasskey')}</AsyncButton>
        </div>
      </>}
    </section>
  );
}

export default PasskeySettings;
