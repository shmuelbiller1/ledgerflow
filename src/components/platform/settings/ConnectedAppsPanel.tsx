/**
 * Section E (#1470): owner consent and revocation for an external assistant, inside the existing
 * Settings > Developer screen. Consent starts with the minimal read subset; evidence submission
 * and draft bill proposals must be checked explicitly. The one-time consent code is shown once and
 * can be copied to the partner app; revocation kills its tokens, cached answers and status links.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link2, Trash2, Copy, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { runCommand } from '../../../lib/runCommand';
import { useAuthStore } from '../../../stores/useAuthStore';
import { formatCurrency } from '../../../lib/moneyFormat';
import { copyWithFeedback } from '../../../lib/clipboard';
import { useArea } from '../../../locales/useArea';
import { connectAppWords } from '../../../locales/areas/connect-app';
import { bookCurrencyFrom } from '../../../lib/bookCurrency';
import { RECORDING_GROUPS, type RecordingGroup } from '../../../lib/recordingRules';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { MoneyInput } from '../../ui/MoneyInput';
import WorkKindChoices from './WorkKindChoices';
import {
  PARTNER_API_BASE, PARTNER_DEFAULT_OPERATIONS, PARTNER_DEFAULT_FIELDS, PARTNER_GRANT_DEFAULT_DAYS, PARTNER_GRANT_MAX_DAYS,
  PARTNER_OPERATIONS, PARTNER_SOURCES_DEFAULT, PARTNER_OPERATION_NAMES, PARTNER_WORK_KINDS,
  type PartnerGrantPublic, type PartnerOperation, type PartnerRecordingSwitch, type PartnerWorkKind,
} from '../../../lib/agentPartnerContract';
import { settingsAccessWords } from '../../../locales/areas/settings-access';
import { fillNodes } from '../../../locales/fillNodes';
import { screenLocale } from '../../../lib/monthTitle';
import { stateWord } from '../../../lib/stateWord';

interface ConsentResponse {
  grant: PartnerGrantPublic;
  authorizationCode: string;
  codeExpiresAt: string;
  codeChallengeRequired: boolean;
  tokenEndpoint: string;
  mcpEndpoint: string;
}

const sourceText = (sources: string[]) => sources.join(', ');

/** E14/E16: off until the owner sets an amount; the same rules and limits as recording bank matches alone. */
function RecordingRow({ grant, workspaceId, home, busy, onSaved, onError }: {
  grant: PartnerGrantPublic; workspaceId: string; home: string; busy: boolean;
  onSaved: (message: string) => Promise<void> | void; onError: (message: string) => void;
}) {
  const t = useArea(settingsAccessWords);
  const modes = [
    { mode: 'record_alone', key: 'recordAlone', title: t('connectedAppsPanel.recordAloneTitle'), note: t('connectedAppsPanel.recordAloneNote') },
    { mode: 'through_app', key: 'throughApp', title: t('connectedAppsPanel.throughAppTitle'), note: t('connectedAppsPanel.throughAppNote') },
  ] as const;
  return (
    <div className="space-y-2 pt-2 border-t border-[var(--line)]">
      <p className="text-xs font-bold text-[var(--text)]">{t('connectedAppsPanel.recordingTitle')}</p>
      {modes.map(({ mode, key, title, note }) => {
        const stored = grant.recording?.[key] ?? null;
        const on = stored?.enabled === true && Boolean(stored.askAboveCents) && stored.currency === home;
        return <RecordingSwitch key={mode} mode={mode} title={title} note={note} stored={stored} on={on} grantId={grant.id}
          workspaceId={workspaceId} home={home} busy={busy} onSaved={onSaved} onError={onError} />;
      })}
      <RecordingKinds grant={grant} workspaceId={workspaceId} busy={busy} onSaved={onSaved} onError={onError} />
    </div>
  );
}

/** E19: one switch for each kind of work the connection may record alone. Missing means all everyday kinds. */
function RecordingKinds({ grant, workspaceId, busy, onSaved, onError }: {
  grant: PartnerGrantPublic; workspaceId: string; busy: boolean;
  onSaved: (message: string) => Promise<void> | void; onError: (message: string) => void;
}) {
  const t = useArea(settingsAccessWords);
  const canChange = useCurrentRole() === 'owner';
  const initial = (grant.recording?.groups ?? [...RECORDING_GROUPS]).filter((group): group is RecordingGroup => (RECORDING_GROUPS as readonly string[]).includes(group));
  const [groups, setGroups] = useState<RecordingGroup[]>(initial);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!workspaceId || !grant.id) return;
    let live = true;
    void runCommand<{ groups: RecordingGroup[] }>({ path: `/api/v1/workspaces/${workspaceId}/connected-apps/${grant.id}/recording-groups` })
      .then(body => { if (live && Array.isArray(body.groups)) { setGroups(body.groups); setLoaded(true); } })
      .catch(() => { if (live) setLoaded(true); });
    return () => { live = false; };
  }, [workspaceId, grant.id]);
  const toggle = async (group: RecordingGroup) => {
    if (!canChange || saving || busy) return;
    const next = RECORDING_GROUPS.filter(item => item === group ? !groups.includes(item) : groups.includes(item));
    setSaving(true);
    try {
      const body = await runCommand<{ groups: RecordingGroup[] }>({ path: `/api/v1/workspaces/${workspaceId}/connected-apps/${grant.id}/recording-groups`, method: 'PATCH', body: { groups: next } });
      setGroups(Array.isArray(body.groups) ? body.groups : next);
      await onSaved(t('connectedAppsPanel.recordingKindsSaved'));
    } catch (err) {
      onError(err instanceof Error ? err.message : t('connectedAppsPanel.recordingKindsCouldNotBeSaved'));
    } finally { setSaving(false); }
  };
  return (
    <div className="space-y-2 pt-2 border-t border-[var(--line)]">
      <p className="text-xs font-bold text-[var(--text)]">{t('connectedAppsPanel.recordingKindsTitle')}</p>
      <p className="text-xs text-[var(--muted)]">{t('connectedAppsPanel.recordingKindsNote')}</p>
      <fieldset className="grid grid-cols-1 md:grid-cols-2 gap-1" disabled={!canChange || busy || saving} aria-label={t('connectedAppsPanel.recordingKindsTitle')}>
        {RECORDING_GROUPS.map(group => {
          const checked = groups.includes(group);
          return (
            <label key={group} className="flex min-h-11 items-center gap-3 rounded-lg border border-[var(--line)] px-3 text-sm text-[var(--text)]">
              <input type="checkbox" checked={checked} disabled={!canChange || busy || saving} onChange={() => void toggle(group)} className="h-4 w-4 shrink-0 accent-[var(--brass)]" />
              <span>{t(`connectedAppsPanel.recordingKind.${group}`)}</span>
            </label>
          );
        })}
      </fieldset>
      {!canChange && <p className="text-xs text-[var(--muted)]">{t('connectedAppsPanel.recordingKindsOnlyOwners')}</p>}
      {loaded && groups.length === 0 && <p className="text-xs text-[var(--muted)]">{t('connectedAppsPanel.recordingKindsNone')}</p>}
    </div>
  );
}

function RecordingSwitch({ mode, title, note, stored, on, grantId, workspaceId, home, busy, onSaved, onError }: {
  mode: 'record_alone' | 'through_app'; title: string; note: string;
  stored: PartnerRecordingSwitch | null;
  on: boolean; grantId: string; workspaceId: string; home: string; busy: boolean;
  onSaved: (message: string) => Promise<void> | void; onError: (message: string) => void;
}) {
  const t = useArea(settingsAccessWords);
  const [cents, setCents] = useState<number>(0);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const value = cents || stored?.askAboveCents || 0;
  const save = async (enabled: boolean) => {
    if (savingRef.current || busy) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await runCommand({ path: `/api/v1/workspaces/${workspaceId}/connected-apps/${grantId}/recording`, method: 'PATCH',
        body: { mode, enabled, ...(enabled ? { askAboveCents: value } : {}) } });
      setCents(0);
      await onSaved(enabled ? t('connectedAppsPanel.recordingSavedOn', { title }) : t('connectedAppsPanel.recordingSavedOff', { title }));
    } catch (err) { onError(err instanceof Error ? err.message : t('connectedAppsPanel.recordingCouldNotBeUpdated')); }
    finally { savingRef.current = false; setSaving(false); }
  };
  return (
    <div className="rounded-lg border border-[var(--line)] p-3 space-y-1">
      <p className="text-xs font-bold text-[var(--text)]">{title} · <span className={on ? 'text-[var(--pos)]' : 'text-[var(--muted)]'}>{on ? t('connectedAppsPanel.recordingOn', { amount: formatCurrency(stored!.askAboveCents!, home) }) : t('connectedAppsPanel.recordingOff')}</span></p>
      <p className="text-xs text-[var(--muted)]">{note}</p>
      {home && <div className="flex flex-wrap items-end gap-2 pt-1">
        <label className="text-xs font-bold text-[var(--muted)]">{t('connectedAppsPanel.alwaysAskAboveHome', { home })}
          <MoneyInput value={value} currency={home} emptyWhenZero disabled={busy || saving} onChange={next => setCents(next)}
            className="w-36 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]" />
        </label>
        <button type="button" disabled={busy || saving || value <= 0 || (on && value === stored?.askAboveCents)} className="btn-tonal text-xs min-h-8 px-2 disabled:opacity-50" onClick={() => void save(true)}>{on ? t('connectedAppsPanel.saveAmount') : t('connectedAppsPanel.turnOn')}</button>
        {on && <button type="button" disabled={busy || saving} className="btn-quiet text-xs min-h-8 px-2" onClick={() => void save(false)}>{t('connectedAppsPanel.turnOff')}</button>}
      </div>}
    </div>
  );
}

export default function ConnectedAppsPanel() {
  const t = useArea(settingsAccessWords);
  const words = useArea(connectAppWords);
  const assistantAddress = `${window.location.origin}${PARTNER_API_BASE}/mcp`;
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const home = useAuthStore(s => bookCurrencyFrom(s.getCurrentWorkspace() as never) ?? '');
  const userId = useAuthStore(s => s.user?.uid ?? null);
  const [grants, setGrants] = useState<PartnerGrantPublic[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [clientId, setClientId] = useState('partner-sample');
  const [clientName, setClientName] = useState('Partner Sample');
  const [clientVersion, setClientVersion] = useState('1.0.0');
  const [purpose, setPurpose] = useState('Accounts payable assistant');
  const [expiresInDays, setExpiresInDays] = useState(String(PARTNER_GRANT_DEFAULT_DAYS));
  const [sources, setSources] = useState(sourceText([...PARTNER_SOURCES_DEFAULT]));
  const [operations, setOperations] = useState<PartnerOperation[]>([...PARTNER_DEFAULT_OPERATIONS]);
  const [work, setWork] = useState<PartnerWorkKind[]>([...PARTNER_WORK_KINDS]);
  const [consent, setConsent] = useState<(ConsentResponse & { workspaceId: string; userId: string }) | null>(null);
  const requestSeq = useRef(0);
  const sameScope = useCallback((scopeWorkspaceId: string, scopeUserId: string) =>
    workspaceId === scopeWorkspaceId && userId === scopeUserId, [workspaceId, userId]);

  const load = useCallback(async () => {
    const scopeWorkspaceId = workspaceId;
    const scopeUserId = userId;
    const seq = ++requestSeq.current;
    if (!scopeWorkspaceId || !scopeUserId) { setGrants([]); setLoading(false); return; }
    setLoading(true);
    setError('');
    try {
      const body = await runCommand<{ grants: PartnerGrantPublic[] }>({ path: `/api/v1/workspaces/${scopeWorkspaceId}/connected-apps` });
      if (requestSeq.current !== seq || !sameScope(scopeWorkspaceId, scopeUserId)) return;
      setGrants(Array.isArray(body.grants) ? body.grants : []);
    } catch (err) {
      if (requestSeq.current !== seq || !sameScope(scopeWorkspaceId, scopeUserId)) return;
      setError(err instanceof Error ? err.message : settingsAccessWords.t('connectedAppsPanel.connectedAppsCouldNotBe'));
    } finally {
      if (requestSeq.current === seq && sameScope(scopeWorkspaceId, scopeUserId)) setLoading(false);
    }
  }, [workspaceId, userId, sameScope]);

  // The parent keys this panel by user and workspace, so a scope change remounts with clear state;
  // cleanup and the sequence check ignore any response from the old scope.
  useEffect(() => {
    if (!workspaceId || !userId) return;
    let live = true;
    void Promise.resolve().then(() => { if (live) void load(); });
    return () => { live = false; requestSeq.current += 1; };
  }, [workspaceId, userId, load]);

  const toggleOperation = (operation: PartnerOperation) => {
    setOperations(current => {
      if (current.includes(operation)) {
        const next = current.filter(item => item !== operation);
        // bills.propose needs evidence.submit; never leave a combination the server refuses.
        return operation === 'evidence.submit' ? next.filter(item => item !== 'bills.propose') : next;
      }
      return [...current, operation].sort((a, b) => PARTNER_OPERATION_NAMES.indexOf(a) - PARTNER_OPERATION_NAMES.indexOf(b));
    });
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!workspaceId || !userId || busy) return;
    const scopeWorkspaceId = workspaceId;
    const scopeUserId = userId;
    const seq = requestSeq.current;
    setBusy(true);
    setError('');
    try {
      const body = await runCommand<ConsentResponse>({
        path: `/api/v1/workspaces/${scopeWorkspaceId}/connected-apps`, method: 'POST',
        body: {
          clientId: clientId.trim(), clientName: clientName.trim(), ...(clientVersion.trim() ? { clientVersion: clientVersion.trim() } : {}),
          purpose: purpose.trim(),
          operations: operations.length ? operations : [...PARTNER_DEFAULT_OPERATIONS],
          ...(operations.includes('drafts.prepare') && work.length < PARTNER_WORK_KINDS.length ? { work } : {}),
          fields: [...PARTNER_DEFAULT_FIELDS],
          sources: sources.split(',').map(item => item.trim()).filter(Boolean),
          expiresInDays: Number(expiresInDays || PARTNER_GRANT_DEFAULT_DAYS),
        },
      });
      if (requestSeq.current !== seq || !sameScope(scopeWorkspaceId, scopeUserId)) return;
      setConsent({ ...body, workspaceId: scopeWorkspaceId, userId: scopeUserId });
      toast.success(t('connectedAppsPanel.externalAssistantConnectedCopyOne'));
      await load();
    } catch (err) {
      if (requestSeq.current !== seq || !sameScope(scopeWorkspaceId, scopeUserId)) return;
      const message = err instanceof Error ? err.message : t('connectedAppsPanel.consentCouldNotBeSaved');
      setError(message);
      toast.error(message);
    } finally { setBusy(false); }
  };

  const toggleSchedule = async (grantId: string, scheduleId: string, enabled: boolean) => {
    if (!workspaceId || !userId) return;
    setBusy(true);
    try {
      await runCommand({ path: `/api/v1/workspaces/${workspaceId}/connected-apps/${grantId}/schedules/${scheduleId}`, method: 'PATCH', body: { enabled } });
      toast.success(t(enabled ? 'connectedAppsPanel.scheduleResumed' : 'connectedAppsPanel.schedulePaused'));
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('connectedAppsPanel.scheduleNotUpdated'));
    } finally { setBusy(false); }
  };

  const removeSchedule = async (grantId: string, scheduleId: string): Promise<{ ok: boolean }> => {
    if (!workspaceId || !userId) return { ok: false };
    setBusy(true);
    try {
      await runCommand({ path: `/api/v1/workspaces/${workspaceId}/connected-apps/${grantId}/schedules/${scheduleId}`, method: 'DELETE' });
      toast.success(t('connectedAppsPanel.scheduleDeleted'));
      await load();
      return { ok: true };
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('connectedAppsPanel.scheduleNotDeleted'));
      return { ok: false };
    } finally { setBusy(false); }
  };

  const revoke = async (grantId: string) => {
    if (!workspaceId || !userId) return;
    const scopeWorkspaceId = workspaceId;
    const scopeUserId = userId;
    const seq = requestSeq.current;
    setBusy(true);
    try {
      await runCommand({ path: `/api/v1/workspaces/${scopeWorkspaceId}/connected-apps/${grantId}`, method: 'DELETE' });
      if (requestSeq.current !== seq || !sameScope(scopeWorkspaceId, scopeUserId)) return;
      if (consent?.grant.id === grantId && consent.workspaceId === scopeWorkspaceId && consent.userId === scopeUserId) setConsent(null);
      toast.success(t('connectedAppsPanel.connectedAppRevokedItsTokens'));
      await load();
    } catch (err) {
      if (requestSeq.current !== seq || !sameScope(scopeWorkspaceId, scopeUserId)) return;
      toast.error(err instanceof Error ? err.message : t('connectedAppsPanel.connectedAppCouldNotBe'));
    } finally { setBusy(false); }
  };

  return (
    <section aria-labelledby="connected-apps-title" className="p-6 bg-[var(--surface)] border border-[var(--line)] rounded-xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 id="connected-apps-title" className="text-base font-black text-[var(--text)] uppercase tracking-tight flex items-center gap-2">
            <Link2 size={18} /> {t('connectedAppsPanel.connectedExternalAssistants')}
          </h2>
          <p className="text-xs text-[var(--muted)] max-w-2xl">
            {t('connectedAppsPanel.giveOneOutsideAppLimited')}
          </p>
        </div>
        <button type="button" onClick={() => void load()} disabled={loading || !workspaceId} className="btn-tonal text-xs min-h-9 px-3 flex items-center gap-2">
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> {t('accessReviewPanel.refresh')}
        </button>
      </div>

      <div className="space-y-2 rounded-xl border border-[var(--line)] p-4">
        <h3 className="text-sm font-bold text-[var(--text)]">{words('address.title')}</h3>
        <p className="text-sm text-[var(--muted)] max-w-2xl">{words('address.how')}</p>
        <div className="flex flex-wrap items-center gap-2">
          <code dir="ltr" className="rounded border border-[var(--line)] px-2 py-1 font-mono text-xs break-all">{assistantAddress}</code>
          <button type="button" className="btn-tonal min-h-11 px-3 text-xs flex items-center gap-1" onClick={() => void copyWithFeedback(assistantAddress, words('address.copied'))}>
            <Copy size={14} /> {words('address.copy')}
          </button>
        </div>
      </div>

      {error && <p role="alert" className="text-xs text-[var(--neg)]">{error}</p>}

      {consent && consent.workspaceId === workspaceId && consent.userId === userId && (
        <div role="status" className="p-4 rounded-xl border border-[var(--brass-line)] bg-[var(--brass)]/10 space-y-2">
          <p className="text-xs font-bold text-[var(--text)]">{t('connectedAppsPanel.oneTimeConsentCodeExpires', { clientName: consent.grant.clientName, clientId: consent.grant.clientId, localeTimeString: new Date(consent.codeExpiresAt).toLocaleTimeString(screenLocale()) })}</p>
          <p className="text-xs text-[var(--muted)]">{fillNodes(t('connectedAppsPanel.grantIdClientId'), { id: <code className="font-mono text-[var(--text)]">{consent.grant.id}</code>, clientId: <code className="font-mono text-[var(--text)]">{consent.grant.clientId}</code> })}</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="text-xs font-mono break-all bg-[var(--surface)] border border-[var(--line)] rounded px-2 py-1">{consent.authorizationCode}</code>
            <button type="button" className="btn-tonal text-xs min-h-8 px-2 flex items-center gap-1"
              onClick={() => void copyWithFeedback(consent.authorizationCode, t('connectedAppsPanel.consentCodeCopied'))}>
              <Copy size={12} /> {t('connectedAppsPanel.copyCode')}
            </button>
          </div>
          <p className="text-xs text-[var(--muted)]">{t('connectedAppsPanel.appExchangesCodeShortLived', { tokenEndpoint: consent.tokenEndpoint, mcpEndpoint: consent.mcpEndpoint })}</p>
        </div>
      )}

      <form onSubmit={submit} className="space-y-4 border border-[var(--line)] rounded-xl p-4">
        <h3 className="text-xs font-black uppercase text-[var(--text)] tracking-widest">{t('connectedAppsPanel.connectApp')}</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <label className="text-xs font-bold text-[var(--muted)] space-y-1">{t('connectedAppsPanel.clientId')}
            <input className="input-field w-full text-sm" value={clientId} onChange={e => setClientId(e.target.value)} required minLength={3} maxLength={64} />
          </label>
          <label className="text-xs font-bold text-[var(--muted)] space-y-1">{t('connectedAppsPanel.clientName')}
            <input className="input-field w-full text-sm" value={clientName} onChange={e => setClientName(e.target.value)} required maxLength={80} />
          </label>
          <label className="text-xs font-bold text-[var(--muted)] space-y-1">{t('connectedAppsPanel.clientVersionOptional')}
            <input className="input-field w-full text-sm" value={clientVersion} onChange={e => setClientVersion(e.target.value)} maxLength={40} />
          </label>
          <label className="text-xs font-bold text-[var(--muted)] space-y-1">{t('connectedAppsPanel.purposeShownReviewers')}
            <input className="input-field w-full text-sm" value={purpose} onChange={e => setPurpose(e.target.value)} required minLength={3} maxLength={200} />
          </label>
          <label className="text-xs font-bold text-[var(--muted)] space-y-1">{t('connectedAppsPanel.allowedEvidenceSourceLabelsComma')}
            <input className="input-field w-full text-sm" value={sources} onChange={e => setSources(e.target.value)} required />
          </label>
          <label className="text-xs font-bold text-[var(--muted)] space-y-1">{t('connectedAppsPanel.expiresDays1', { partnerGrantMaxDays: PARTNER_GRANT_MAX_DAYS })}
            <input className="input-field w-full text-sm" type="number" min={1} max={PARTNER_GRANT_MAX_DAYS} value={expiresInDays} onChange={e => setExpiresInDays(e.target.value)} required />
          </label>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-xs font-bold text-[var(--muted)]">{t('connectedAppsPanel.allowedOperations')}</legend>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {PARTNER_OPERATIONS.map(operation => {
              const checked = operations.includes(operation.name);
              const locked = operation.name === 'capabilities.read' || operation.name === 'status.read';
              return (
                <label key={operation.name} className="flex items-start gap-2 text-xs text-[var(--text)]">
                  <input type="checkbox" checked={checked} disabled={locked || busy}
                    onChange={() => toggleOperation(operation.name)} className="mt-0.5" />
                  <span><span className="font-mono font-bold">{operation.name}</span> — {operation.description}{locked ? ` ${t('connectedAppsPanel.alwaysIncluded')}` : ''}</span>
                </label>
              );
            })}
          </div>
          {operations.includes('drafts.prepare') && <WorkKindChoices value={work} onChange={setWork} disabled={busy} />}
          <p className="text-xs text-[var(--muted)]">{t('connectedAppsPanel.appOnlyDoesWhatTicked')}</p>
        </fieldset>
        <button type="submit" disabled={busy || !workspaceId} className="btn-primary text-sm min-h-10 px-4 disabled:opacity-50">
          {busy ? t('aISettings.saving') : t('connectedAppsPanel.giveConsent')}
        </button>
      </form>

      <div className="space-y-3">
        <h3 className="text-xs font-black uppercase text-[var(--text)] tracking-widest">{t('connectedAppsPanel.connectedApps', { count: grants.length })}</h3>
        {grants.length === 0 && <p className="text-xs text-[var(--muted)]">{t('connectedAppsPanel.noExternalAssistantConnectedWorkspace')}</p>}
        {grants.map(grant => (
          <article key={grant.id} className="p-4 border border-[var(--line)] rounded-xl bg-[var(--ink)]/40 space-y-2">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <p className="text-sm font-bold text-[var(--text)]">{grant.clientName} <span className="font-mono text-xs text-[var(--muted)]">({grant.clientId})</span></p>
                <p className="text-xs text-[var(--muted)]">{t('connectedAppsPanel.purpose', { purpose: grant.purpose })}</p>
                <p className="text-xs text-[var(--muted)]">{fillNodes(t('connectedAppsPanel.grantIdClientId2'), { id: <code className="font-mono text-[var(--text)]">{grant.id}</code>, clientId: <code className="font-mono text-[var(--text)]">{grant.clientId}</code> })}</p>
                <p className="text-xs text-[var(--muted)]">{fillNodes(t('connectedAppsPanel.statusExpiresSources'), { status: <span className="font-bold uppercase">{stateWord(grant.status)}</span>, value: new Date(grant.expiresAt).toLocaleString(screenLocale()), sources: grant.sources.join(', ') })}</p>
                <p className="text-xs text-[var(--muted)]">{t('connectedAppsPanel.operationsFields', { operations: `${grant.operations.join(', ')}${grant.work ? ` (${grant.work.join(', ')})` : ''}`, fields: grant.fields.join(', ') })}</p>
                <p className="text-xs text-[var(--muted)]">{grant.lastAccessAt ? t('connectedAppsPanel.lastAccessTodayRequestsEvidence', { value: new Date(grant.lastAccessAt).toLocaleString(screenLocale()), requests: grant.usage?.requests ?? 0, requestsPerDay: grant.budget.requestsPerDay, evidence: grant.usage?.evidence ?? 0, evidencePerDay: grant.budget.evidencePerDay, proposals: grant.usage?.proposals ?? 0, proposalsPerDay: grant.budget.proposalsPerDay }) : t('connectedAppsPanel.lastAccessNeverTodayRequests', { requests: grant.usage?.requests ?? 0, requestsPerDay: grant.budget.requestsPerDay, evidence: grant.usage?.evidence ?? 0, evidencePerDay: grant.budget.evidencePerDay, proposals: grant.usage?.proposals ?? 0, proposalsPerDay: grant.budget.proposalsPerDay })}</p>
                <p className="text-xs text-[var(--muted)]">{grant.lastError ? t('connectedAppsPanel.lastError', { code: grant.lastError.code, value: new Date(grant.lastError.at).toLocaleString(screenLocale()) }) : t('connectedAppsPanel.lastErrorNone')}</p>
                {grant.schedules?.length > 0 && (
                  <div className="space-y-1 pt-1">
                    <p className="text-xs font-bold text-[var(--text)]">{t('connectedAppsPanel.schedules', { count: grant.schedules.length })}</p>
                    {grant.schedules.map(schedule => (
                      <div key={schedule.id} className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
                        <span className="font-mono">{t(schedule.enabled ? 'connectedAppsPanel.scheduleActive' : 'connectedAppsPanel.schedulePausedNext', { kind: schedule.kind, frequency: schedule.frequency, time: schedule.timeUtc, next: new Date(schedule.nextRunAt).toLocaleString(screenLocale()) })}</span>
                        <button type="button" disabled={busy || grant.status === 'revoked'} className="btn-tonal text-xs min-h-7 px-2 disabled:opacity-50" onClick={() => void toggleSchedule(grant.id, schedule.id, !schedule.enabled)}>{t(schedule.enabled ? 'connectedAppsPanel.pause' : 'connectedAppsPanel.resume')}</button>
                        <button type="button" disabled={busy || grant.status === 'revoked'} className="btn-tonal text-xs min-h-7 px-2 text-[var(--neg)] disabled:opacity-50" onClick={() => void removeSchedule(grant.id, schedule.id)}>{t('connectedAppsPanel.delete')}</button>
                      </div>
                    ))}
                  </div>
                )}
                <RecordingRow grant={grant} workspaceId={workspaceId ?? ''} home={home} busy={busy}
                  onSaved={async message => { toast.success(message); await load(); }} onError={message => toast.error(message)} />
                {grant.workRequests?.length > 0 && (
                  <div className="space-y-1 pt-1">
                    <p className="text-xs font-bold text-[var(--text)]">{t('connectedAppsPanel.workRequests', { count: grant.workRequests.length })}</p>
                    {grant.workRequests.slice(-5).map(request => (
                      <p key={request.id} className="text-xs text-[var(--muted)]"><span className="font-mono">{request.kind}</span> · {stateWord(request.status)} · {request.about ? `${request.about.vendorName}${request.about.invoiceNumber ? ` ${request.about.invoiceNumber}` : ''}, ${request.about.date}, ${formatCurrency(request.about.amountCents, request.about.currency)}` : t('connectedAppsPanel.evidence', { id: request.evidenceId })}{request.note ? ` · ${request.note}` : ''}</p>
                    ))}
                  </div>
                )}
              </div>
              <button type="button" disabled={busy || grant.status === 'revoked'} onClick={() => void revoke(grant.id)}
                className="btn-tonal text-xs min-h-9 px-3 flex items-center gap-2 text-[var(--neg)] disabled:opacity-50">
                <Trash2 size={14} /> {grant.status === 'revoked' ? t('connectedAppsPanel.revoked') : t('connectedAppsPanel.revoke')}
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
