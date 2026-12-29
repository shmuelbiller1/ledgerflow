import React, { useCallback, useEffect, useId, useState } from 'react';
import { runCommand } from '../../lib/runCommand';
import { useUiLanguage } from '../../lib/i18n/useUiLanguage';
import ExpandableSection from '../ui/ExpandableSection';
import { useAssistantText } from './assistantText';
import type { Language } from '../../locales/config';

/**
 * FLO-Q (D1–D4) in Flo settings: what is kept for quality, and who may share book content with support.
 *
 * The free plan keeps cleaned diagnostics by default; a paid plan keeps metadata only unless the person
 * opts in or reports an answer. A report always shares cleaned diagnostics for that one answer (D2).
 * Nobody can turn on recording of a turn that already happened.
 */
type Preference = 'on' | 'off' | 'default';
type Policy = 'members' | 'managers' | 'off';

/** The five sentences the server sends in both languages (RETENTION_NOTICE in lib/floQuality/retention). */
interface RetentionNotice {
  metadata: string; cleaned: string; support: string; never: string; training: string;
}

interface Options {
  plan: 'free' | 'paid';
  diagnosticsPreference: Preference;
  role: 'owner' | 'accountant' | 'bookkeeper' | 'viewer';
  policy: Policy;
  retention: Record<Language, RetentionNotice>;
  explanation: Record<Language, string>;
}

export function FloDataSettings({ workspaceId }: { workspaceId: string }) {
  const id = useId();
  const t = useAssistantText();
  // The server sends the retention notice in both languages; the reader's choice decides which one is shown.
  const language = useUiLanguage();
  const [options, setOptions] = useState<Options | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  // The load failure is a flag, not a message: the wording is chosen at render, in the reader's language,
  // so this callback depends on the workspace alone (the text function is rebuilt on every render).
  const load = useCallback(() => runCommand<Options>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/flo/feedback/options` })
    .then(data => { setOptions(data); setError(''); setLoadFailed(false); })
    .catch(() => setLoadFailed(true))
    .finally(() => setLoading(false)), [workspaceId]);

  useEffect(() => { void (async () => { await load(); })(); }, [load]);

  const savePreference = async (value: Preference): Promise<boolean> => {
    setBusy(true); setNotice('');
    try {
      await runCommand({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/flo/preferences/diagnostics`, method: 'POST', body: { value } });
      setNotice(t('Saved.'));
      await load();
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : t('The setting could not be saved.')); return false; }
    finally { setBusy(false); }
  };

  const savePolicy = async (value: Policy): Promise<boolean> => {
    setBusy(true); setNotice('');
    try {
      await runCommand({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/flo/preferences/content-sharing`, method: 'POST', body: { value } });
      setNotice(t('Saved.'));
      await load();
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : t('The setting could not be saved.')); return false; }
    finally { setBusy(false); }
  };

  const canSetPolicy = options?.role === 'owner' || options?.role === 'accountant';
  // The one shared disclosure primitive (docs/DESIGN_SYSTEM.md): a hand-rolled disclosure is retired.
  return <ExpandableSection title={t('Flo data settings')}>
    <div className="space-y-3 text-sm text-[var(--muted)]">
      {(error || loadFailed) && <p role="alert" className="text-[var(--neg)]">{error || t('The data settings could not be loaded.')} <button type="button" className="underline" disabled={loading || busy} aria-busy={loading || busy} onClick={() => { setLoading(true); setError(''); setLoadFailed(false); void load(); }}>{loading ? t('Loading…') : t('Try again')}</button></p>}
      {loading && !options && !error && !loadFailed && <p role="status">{t('Loading…')}</p>}
      {notice && <p role="status" className="text-[var(--pos)]">{notice}</p>}
      <label htmlFor={`${id}-diagnostics`} className="block font-semibold text-[var(--text)]">{t('Answers kept for quality')}
        <select id={`${id}-diagnostics`} value={options?.diagnosticsPreference ?? 'default'} disabled={!options || busy} aria-busy={!options || busy}
          onChange={event => void savePreference(event.target.value as Preference)}
          className="input-field mt-1 w-full">
          <option value="default">{t('Default for my plan')}</option>
          <option value="on">{t('On: keep cleaned diagnostics')}</option>
          <option value="off">{t('Off: keep metadata only')}</option>
        </select>
      </label>
      <p>{t('On the free plan, each answer is stored cleaned (names, dates and amounts replaced) for 30 days. On a paid plan only metadata is kept unless you choose On or report a specific answer. Reporting an answer always shares that answer’s cleaned diagnostics.')}</p>

      <label htmlFor={`${id}-policy`} className="block font-semibold text-[var(--text)]">{t('Who may share book content with support')}
        <select id={`${id}-policy`} value={options?.policy ?? 'members'} disabled={!options || busy || !canSetPolicy} aria-busy={!options || busy}
          onChange={event => void savePolicy(event.target.value as Policy)}
          className="input-field mt-1 w-full">
          <option value="members">{t('Anyone with a writing role')}</option>
          <option value="managers">{t('Owners and accountants only')}</option>
          <option value="off">{t('Nobody')}</option>
        </select>
      </label>
      {!canSetPolicy && <p>{t('Only an owner or accountant can change this.')}</p>}
      {options && <p className="text-xs">{options.retention[language].metadata} {options.retention[language].training} {options.retention[language].never}</p>}
    </div>
  </ExpandableSection>;
}
