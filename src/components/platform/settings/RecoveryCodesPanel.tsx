import { recoveryCodesCall } from './recoveryCodesApi';
import React, { useEffect, useId, useState } from 'react';
import { toast } from 'sonner';
import { safeConfirm } from '../../../lib/utils';

import { BRAND_NAME, BRAND } from '../../../config/brand';
import { settingsAccessWords } from '../../../locales/areas/settings-access';
import { useArea } from '../../../locales/useArea';
/**
 * Recovery codes for two-step login (L-85): ten one-time codes for the day the authenticator app is
 * lost. Shown once when made (copy or download them then); making new ones ends the old ones. On the
 * code step of sign-in, "Use a recovery code" takes one.
 */

export default function RecoveryCodesPanel() {
  const t = useArea(settingsAccessWords);
  const id = useId();
  const [left, setLeft] = useState<number | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    recoveryCodesCall('GET').then(s => { if (live) setLeft(s.left ?? 0); }).catch(() => { if (live) setLeft(null); });
    return () => { live = false; };
  }, []);

  const make = async () => {
    if (left && !safeConfirm(left === 1 ? t('recoveryCodesPanel.youHave1UnusedRecovery') : t('recoveryCodesPanel.youHaveUnusedRecoveryCodes', { left }))) return;
    setBusy(true);
    setError('');
    try {
      const made = await recoveryCodesCall('POST');
      setCodes(made.codes || []);
      setLeft((made.codes || []).length);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 border-t border-[var(--line)] pt-4" aria-labelledby={`${id}-title`} role="group">
      <h4 id={`${id}-title`} className="text-sm font-bold text-[var(--text)]">{t('recoveryCodesPanel.recoveryCodes')}</h4>
      <p className="text-xs text-[var(--muted)]">{t('recoveryCodesPanel.ifYouLosePhoneYour')}</p>
      <p role="status" className="text-sm text-[var(--text)]">{left === null ? t('recoveryCodesPanel.recoveryCodeStatusUnavailable') : left ? left === 1 ? t('recoveryCodesPanel.1UnusedRecoveryCodeLeft') : t('recoveryCodesPanel.unusedRecoveryCodesLeft', { left }) : t('recoveryCodesPanel.noRecoveryCodesYet')}</p>
      {error && <p role="alert" className="text-sm text-[var(--neg)] break-words">{error}</p>}
      {codes ? (
        <RecoveryCodesList codes={codes} onDone={() => setCodes(null)} requireConfirm />
      ) : (
        <button type="button" disabled={busy} aria-busy={busy || undefined} className="min-h-11 px-4 bg-[var(--surface)] border border-[var(--line)] rounded-xl" onClick={() => void make()}>
          {busy ? t('recoveryCodesPanel.working') : left ? t('recoveryCodesPanel.makeNewRecoveryCodes') : t('recoveryCodesPanel.makeRecoveryCodes')}
        </button>
      )}
    </div>
  );
}

/**
 * The codes, shown once, with Copy and Download. With `requireConfirm` the person must tick that they
 * saved them before Done works: two-step login without saved codes can lock someone out for good.
 */
export function RecoveryCodesList({ codes, onDone, requireConfirm = false }: { codes: string[]; onDone: () => void; requireConfirm?: boolean }) {
  const t = useArea(settingsAccessWords);
  const id = useId();
  const [saved, setSaved] = useState(false);
  const text = () => `${t('recoveryCodesPanel.recoveryCodesEachWorksOnce', { product: BRAND_NAME, codes: codes.join('\n') })}
`;
  const download = () => {
    const url = URL.createObjectURL(new Blob([text()], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${BRAND.fileSlug}-recovery-codes.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  return (
    <div className="space-y-2">
      <p className="text-sm font-semibold text-[var(--text)]">{t('recoveryCodesPanel.saveTheseNowTheyNot')}</p>
      <ol className="grid grid-cols-2 gap-1 font-mono text-sm text-[var(--text)]" aria-label={t('recoveryCodesPanel.yourRecoveryCodes')}>
        {codes.map(c => <li key={c}>{c}</li>)}
      </ol>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="min-h-11 px-4 border border-[var(--line)] rounded-xl" onClick={() => { void navigator.clipboard?.writeText(text()).then(() => toast.success(t('recoveryCodesPanel.recoveryCodesCopied'))); }}>{t('recoveryCodesPanel.copy')}</button>
        <button type="button" className="min-h-11 px-4 border border-[var(--line)] rounded-xl" onClick={download}>{t('recoveryCodesPanel.downloadTxt')}</button>
      </div>
      {requireConfirm && (
        <div className="flex items-start gap-2">
          <input id={`${id}-saved`} type="checkbox" className="mt-1 h-5 w-5" checked={saved} onChange={e => setSaved(e.target.checked)} />
          <label htmlFor={`${id}-saved`} className="text-sm text-[var(--text)]">{t('recoveryCodesPanel.iSavedTheseCodesSomewhere')}</label>
        </div>
      )}
      <button type="button" disabled={requireConfirm && !saved} className="min-h-11 px-4 border border-[var(--line)] rounded-xl disabled:opacity-50" onClick={onDone}>
        {requireConfirm ? t('recoveryCodesPanel.done') : t('recoveryCodesPanel.iSavedThem')}
      </button>
    </div>
  );
}
