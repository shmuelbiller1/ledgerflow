/**
 * CONNECTED-APPS: one connected app's Manage panel.
 *
 * The three choices a person understands (read only, prepare and approve, record without asking) sit
 * on top. Everything a person can change today stays in the sections that open: the exact operations
 * and kinds of work, recording inside the app, schedules and the technical details. Saves send only
 * the difference and use the same owner-only server checks as Settings > Developer.
 */
import React, { useId, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import ExpandableSection from '../../../components/ui/ExpandableSection';
import WorkKindChoices from '../../../components/platform/settings/WorkKindChoices';
import RecordingChoice from '../../../components/platform/settings/RecordingChoice';
import AppRuns from '../../../components/platform/settings/AppRuns';
import { MoneyInput } from '../../../components/ui/MoneyInput';
import { useArea } from '../../../locales/useArea';
import { connectAppWords } from '../../../locales/areas/connect-app';
import { settingsAccessWords } from '../../../locales/areas/settings-access';
import { recordingAloneWords } from '../../../locales/areas/recording-alone';
import { commonWords } from '../../../locales/areas/common';
import { formatCurrency } from '../../../lib/moneyFormat';
import { commandErrorMessage, runCommand } from '../../../lib/runCommand';
import { screenLocale } from '../../../lib/monthTitle';
import { stateWord } from '../../../lib/stateWord';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { RECORDING_GROUPS, recordingGroupsOf, type RecordingGroup } from '../../../lib/recordingRules';
import type { RecordingChange } from '../../../hooks/useFloRecording';
import {
  PARTNER_ALWAYS_OPERATIONS, PARTNER_KEY_OPERATIONS, PARTNER_OPERATION_NAMES, PARTNER_WORK_KINDS,
  withNeededOperations, type PartnerGrantPublic, type PartnerOperation, type PartnerWorkKind,
} from '../../../lib/agentPartnerContract';

type Mode = 'read' | 'prepare' | 'alone';

interface PermissionsSnapshot { operations: PartnerOperation[]; work: PartnerWorkKind[]; addSafe: boolean }

interface Draft {
  mode: Mode;
  operations: PartnerOperation[];
  work: PartnerWorkKind[];
  addSafe: boolean;
  askAboveCents: number;
  askAbovePerDayCents: number;
  groups: RecordingGroup[];
  /** How permissions stood when Manage opened; Save sends only deliberate edits from this baseline. */
  was: PermissionsSnapshot;
}

const READ_ONLY_SET = new Set<PartnerOperation>(['capabilities.read', 'reports.read', 'books.read', 'status.read']);
const readOnly = (operations: readonly PartnerOperation[]) => operations.filter(operation => READ_ONLY_SET.has(operation));
const hasWrite = (operations: readonly PartnerOperation[]) => operations.some(operation => !READ_ONLY_SET.has(operation));
const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every(item => b.includes(item));

function modeOf(grant: PartnerGrantPublic, home: string): Mode {
  const alone = grant.recording?.recordAlone;
  const aloneOn = alone?.enabled === true && Boolean(alone.askAboveCents) && alone.currency === home
    && grant.operations.includes('drafts.prepare') && grant.operations.includes('drafts.record');
  if (aloneOn) return 'alone';
  return hasWrite(grant.operations) ? 'prepare' : 'read';
}

function permissionsOf(grant: PartnerGrantPublic): PermissionsSnapshot {
  return {
    operations: [...grant.operations],
    work: [...(grant.work ?? PARTNER_WORK_KINDS)],
    addSafe: grant.addSafe === true,
  };
}

function draftOf(grant: PartnerGrantPublic, home: string): Draft {
  const alone = grant.recording?.recordAlone;
  const sameCurrency = alone?.currency === home;
  const was = permissionsOf(grant);
  return {
    ...was,
    mode: modeOf(grant, home),
    askAboveCents: sameCurrency ? alone?.askAboveCents ?? 0 : 0,
    askAbovePerDayCents: sameCurrency ? alone?.askAbovePerDayCents ?? 0 : 0,
    groups: [...recordingGroupsOf(grant.recording?.groups)],
    was,
  };
}

/** Move the baseline to a newer grant, keeping only edits the person made against the old baseline. */
function reconcileGrants(draft: Draft, grant: PartnerGrantPublic): Draft {
  const next = permissionsOf(grant);
  if (sameList(draft.was.operations, next.operations) && sameList(draft.was.work, next.work) && draft.was.addSafe === next.addSafe) return draft;
  const operations = next.operations.filter(operation => !(draft.was.operations.includes(operation) && !draft.operations.includes(operation)));
  for (const operation of draft.operations) if (!draft.was.operations.includes(operation) && !operations.includes(operation)) operations.push(operation);
  const work = next.work.filter(kind => !(draft.was.work.includes(kind) && !draft.work.includes(kind)));
  for (const kind of draft.work) if (!draft.was.work.includes(kind) && !work.includes(kind)) work.push(kind);
  const addSafe = draft.addSafe !== draft.was.addSafe ? draft.addSafe : next.addSafe;
  return { ...draft, operations, work, addSafe, was: next };
}

const moneyField = 'w-40 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)]';

export default function ConnectedAppManage({ grant, workspaceId, home, busy, onSaved, onRevoked }: {
  grant: PartnerGrantPublic; workspaceId: string; home: string; busy: boolean;
  onSaved: (updated?: PartnerGrantPublic) => Promise<void>;
  onRevoked: (grantId: string) => Promise<void>;
}) {
  const t = useArea(connectAppWords);
  const recordingT = useArea(recordingAloneWords);
  const settingsT = useArea(settingsAccessWords);
  const commonT = useArea(commonWords);
  const id = useId();
  const [baselineGrant, setBaselineGrant] = useState(grant);
  const [draft, setDraft] = useState<Draft>(() => draftOf(grant, home));
  if (baselineGrant !== grant) {
    setBaselineGrant(grant);
    setDraft(current => reconcileGrants(current, grant));
  }
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busyAction, setBusyAction] = useState('');
  const fresh = grant.newOperations ?? [];
  const locked = saving || busy || Boolean(busyAction);
  const throughApp = grant.recording?.throughApp ?? null;
  const throughAppActive = throughApp?.enabled === true && Boolean(throughApp.askAboveCents) && throughApp.currency === home;
  const offered = grant.oauthFlow === 'connection_key' ? PARTNER_KEY_OPERATIONS : PARTNER_OPERATION_NAMES;

  const toggleOperation = (operation: PartnerOperation) => {
    if (PARTNER_ALWAYS_OPERATIONS.includes(operation)) return;
    setDraft(current => {
      let operations: PartnerOperation[];
      if (current.operations.includes(operation)) {
        operations = current.operations.filter(item => item !== operation && !(operation === 'evidence.submit' && item === 'bills.propose'));
      } else {
        operations = withNeededOperations([...current.operations, operation]);
      }
      const recordingReady = operations.includes('drafts.prepare') && operations.includes('drafts.record');
      const mode: Mode = current.mode === 'alone' && !recordingReady
        ? 'prepare'
        : current.mode === 'read' && hasWrite(operations)
          ? 'prepare'
          : current.mode === 'prepare' && !hasWrite(operations) && !throughAppActive
            ? 'read'
            : current.mode;
      return { ...current, operations, mode };
    });
  };

  const chooseMode = (next: Mode) => {
    setDraft(current => {
      if (next === current.mode) return current;
      if (next === 'read') {
        return { ...current, mode: 'read', operations: withNeededOperations(readOnly(current.operations)) };
      }
      if (next === 'prepare') {
        let operations = withNeededOperations(current.operations);
        if (!operations.includes('drafts.prepare')) operations = withNeededOperations([...operations, 'drafts.prepare']);
        if (!throughAppActive) operations = operations.filter(operation => operation !== 'drafts.record');
        return { ...current, mode: 'prepare', operations };
      }
      return {
        ...current, mode: 'alone',
        operations: withNeededOperations([...current.operations, 'drafts.prepare', 'drafts.record']),
      };
    });
  };

  const failure = (err: unknown) => {
    const message = commandErrorMessage(err, uiLanguageNow()) || t('change.failed');
    setError(message);
    toast.error(message);
  };

  const save = async () => {
    if (locked) return;
    setError('');
    setSaved(false);
    if (draft.mode === 'alone') {
      if (!home) { setError(t('manage.noCurrency')); return; }
      if (draft.askAboveCents <= 0) { setError(t('manage.mustSetAmount')); return; }
      if (!draft.operations.includes('drafts.prepare') || !draft.operations.includes('drafts.record')) {
        setError(t('manage.needDrafts'));
        return;
      }
    }
    setSaving(true);
    try {
      const desiredOperations = withNeededOperations(draft.operations);
      const add = desiredOperations.filter(operation => !draft.was.operations.includes(operation));
      const remove = draft.was.operations.filter(operation => !desiredOperations.includes(operation));
      const desiredWork = draft.work.length ? draft.work : [...PARTNER_WORK_KINDS];
      const addWork = desiredWork.filter(kind => !draft.was.work.includes(kind));
      const removeWork = draft.was.work.filter(kind => !desiredWork.includes(kind));
      const addSafeChanged = draft.addSafe !== draft.was.addSafe;
      const permissionsChanged = Boolean(add.length || remove.length || addWork.length || removeWork.length || addSafeChanged);
      const storedAlone = grant.recording?.recordAlone ?? null;
      const aloneOn = storedAlone?.enabled === true && Boolean(storedAlone.askAboveCents) && storedAlone.currency === home;
      const storedGroups = recordingGroupsOf(grant.recording?.groups);
      const groupsChanged = !sameList(draft.groups, storedGroups);
      const perDay = draft.askAbovePerDayCents > 0 ? draft.askAbovePerDayCents : null;
      const aloneChanged = !aloneOn
        || draft.askAboveCents !== (storedAlone?.askAboveCents ?? 0)
        || perDay !== (storedAlone?.askAbovePerDayCents ?? null)
        || groupsChanged;
      const turnOffAlone = draft.mode !== 'alone' && grant.recording?.recordAlone?.enabled === true;
      let updated: PartnerGrantPublic | undefined;

      if (turnOffAlone) {
        const result = await runCommand<{ grant: PartnerGrantPublic }>({
          path: `/api/v1/workspaces/${workspaceId}/connected-apps/${grant.id}/recording`,
          method: 'PATCH', body: { mode: 'record_alone', enabled: false },
        });
        updated = result.grant;
      }
      if (permissionsChanged) {
        const result = await runCommand<{ grant: PartnerGrantPublic }>({
          path: `/api/v1/workspaces/${workspaceId}/connected-apps`, method: 'POST',
          body: {
            permissions: {
              grantId: grant.id, add, remove, addWork, removeWork, seen: [],
              ...(addSafeChanged ? { addSafe: draft.addSafe } : {}),
            },
          },
        });
        updated = result.grant;
      }
      if (draft.mode === 'alone' && aloneChanged) {
        const body: Record<string, unknown> = {
          mode: 'record_alone', enabled: true, askAboveCents: draft.askAboveCents,
          askAbovePerDayCents: perDay,
        };
        if (groupsChanged || !aloneOn) body.groups = draft.groups;
        const result = await runCommand<{ grant: PartnerGrantPublic }>({
          path: `/api/v1/workspaces/${workspaceId}/connected-apps/${grant.id}/recording`,
          method: 'PATCH', body,
        });
        updated = result.grant;
      }
      await onSaved(updated);
      setSaved(true);
      toast.success(t('change.saved'));
    } catch (err) {
      failure(err);
    } finally { setSaving(false); }
  };

  const decideFresh = async (allow: boolean) => {
    if (locked || !fresh.length) return;
    setSaving(true); setError(''); setSaved(false);
    try {
      const result = await runCommand<{ grant: PartnerGrantPublic }>({
        path: `/api/v1/workspaces/${workspaceId}/connected-apps`, method: 'POST',
        body: { permissions: { grantId: grant.id, seen: fresh, ...(allow ? { add: fresh } : {}) } },
      });
      await onSaved(result.grant);
      toast.success(allow ? t('change.saved') : t('new.no'));
    } catch (err) { failure(err); }
    finally { setSaving(false); }
  };

  const saveThroughApp = async (change: RecordingChange) => {
    const result = await runCommand<{ grant: PartnerGrantPublic }>({
      path: `/api/v1/workspaces/${workspaceId}/connected-apps/${grant.id}/recording`, method: 'PATCH',
      body: { mode: 'through_app', ...change },
    });
    await onSaved(result.grant);
  };

  const runSchedule = async (action: 'toggle' | 'delete', scheduleId: string, enabled: boolean) => {
    if (locked) return;
    setBusyAction(`${action}:${scheduleId}`);
    try {
      const path = `/api/v1/workspaces/${workspaceId}/connected-apps/${grant.id}/schedules/${scheduleId}`;
      const result = action === 'toggle'
        ? await runCommand<{ grant: PartnerGrantPublic }>({ path, method: 'PATCH', body: { enabled: !enabled } })
        : await runCommand<{ grant: PartnerGrantPublic }>({ path, method: 'DELETE' });
      toast.success(settingsT(action === 'toggle'
        ? (enabled ? 'connectedAppsPanel.schedulePaused' : 'connectedAppsPanel.scheduleResumed')
        : 'connectedAppsPanel.scheduleDeleted'));
      await onSaved(result.grant);
    } catch (err) {
      toast.error(commandErrorMessage(err, uiLanguageNow()) || settingsT(action === 'toggle' ? 'connectedAppsPanel.scheduleNotUpdated' : 'connectedAppsPanel.scheduleNotDeleted'));
    } finally { setBusyAction(''); }
  };

  const disconnect = async () => {
    if (locked) return;
    setSaving(true); setError('');
    try {
      await runCommand({ path: `/api/v1/workspaces/${workspaceId}/connected-apps/${grant.id}`, method: 'DELETE' });
      toast.success(t('page.connected.stopped'));
      await onRevoked(grant.id);
    } catch (err) { failure(err); }
    finally { setSaving(false); }
  };

  const dateText = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleDateString(screenLocale(), { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
  const modeCard = (value: Mode, title: string, note: string) => (
    <div className="option-state min-w-0 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 transition-colors hover:border-[var(--brass-line)]"
      aria-current={draft.mode === value ? 'true' : undefined}>
      <div className="flex items-start gap-3">
        <input id={`${id}-mode-${value}`} type="radio" name={`${id}-mode`} value={value} checked={draft.mode === value} disabled={locked}
          onChange={() => chooseMode(value)} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--brass)]" />
        <label htmlFor={`${id}-mode-${value}`} className="min-w-0 cursor-pointer space-y-1">
          <span className="block text-sm font-bold text-[var(--text)]">{title}</span>
          <span className="block text-sm text-[var(--muted)]">{note}</span>
        </label>
      </div>
      {value === 'alone' && draft.mode === 'alone' && (
        <div className="mt-3 grid grid-cols-1 gap-3 ps-7 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor={`${id}-ask`} className="block text-xs font-semibold text-[var(--muted)]">{t('manage.askAbove')}</label>
            <div className="flex items-center gap-1.5">
              <MoneyInput id={`${id}-ask`} value={draft.askAboveCents} currency={home || undefined} emptyWhenZero disabled={locked}
                onChange={cents => setDraft(current => ({ ...current, askAboveCents: cents }))} className={moneyField} />
              {home && <span className="text-xs font-semibold text-[var(--muted)]">{home}</span>}
            </div>
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-day`} className="block text-xs font-semibold text-[var(--muted)]">{t('manage.mostInDay')}</label>
            <div className="flex items-center gap-1.5">
              <MoneyInput id={`${id}-day`} value={draft.askAbovePerDayCents} currency={home || undefined} emptyWhenZero disabled={locked}
                onChange={cents => setDraft(current => ({ ...current, askAbovePerDayCents: cents }))} className={moneyField} />
              {home && <span className="text-xs font-semibold text-[var(--muted)]">{home}</span>}
            </div>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <section aria-label={t('manage.heading', { name: grant.clientName })} className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 md:p-5 space-y-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-base font-black text-[var(--text)]">{t('manage.heading', { name: grant.clientName })}</h3>
          <p className="text-xs text-[var(--muted)]">{t('manage.headingNote')}</p>
        </div>
      </div>

      {fresh.length > 0 && (
        <div className="space-y-2 rounded-xl border border-[var(--brass-line)] bg-[var(--brass-soft)] p-4">
          <p className="text-sm font-bold text-[var(--text)]">{t('new.title', { name: grant.clientName })}</p>
          <ul className="list-disc space-y-0.5 ps-5 text-sm text-[var(--text)]">
            {fresh.map(operation => <li key={operation}>{t(`op.${operation}`)}</li>)}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={locked} className="btn-tonal min-h-11 px-4 text-sm font-bold disabled:opacity-50"
              onClick={() => void decideFresh(true)}>{t('allow')}</button>
            <button type="button" disabled={locked} className="btn-tonal min-h-11 px-4 text-sm disabled:opacity-50"
              onClick={() => void decideFresh(false)}>{t('new.no')}</button>
          </div>
        </div>
      )}

      <div className="space-y-3">
        {modeCard('read', t('manage.readOnly'), t('manage.readOnlyNote'))}
        {modeCard('prepare', t('manage.prepare'), t('manage.prepareNote'))}
        {grant.oauthFlow !== 'connection_key' && modeCard('alone', t('manage.alone'), draft.askAboveCents > 0 && home
          ? t('manage.aloneNote', { amount: formatCurrency(draft.askAboveCents, home) })
          : t('manage.aloneNoteEmpty'))}
      </div>

      {draft.mode === 'alone' && (
      <section className="space-y-3">
        <h4 className="text-sm font-bold text-[var(--text)]">{t('manage.whatItMayRecord')}</h4>
        <p className="text-xs text-[var(--muted)]">{recordingT('locked')}</p>
        <fieldset className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2" disabled={locked}>
          <legend className="sr-only">{recordingT('kinds')}</legend>
          {RECORDING_GROUPS.map(group => (
            <label key={group} className="flex min-h-11 items-center gap-3 text-sm text-[var(--text)]">
              <input type="checkbox" className="h-5 w-5 shrink-0" checked={draft.groups.includes(group)} disabled={locked}
                onChange={() => setDraft(current => ({
                  ...current,
                  groups: RECORDING_GROUPS.filter(row => row === group ? !current.groups.includes(row) : current.groups.includes(row)),
                }))} />
              <span>{recordingT(`kind.${group}`)}</span>
            </label>
          ))}
        </fieldset>
      </section>
      )}

      <ExpandableSection title={t('manage.whatItMayRead')} bodyClassName="space-y-3">
        <fieldset className="space-y-1" disabled={locked}>
          <legend className="text-sm font-semibold text-[var(--text)]">{t('may')}</legend>
          {offered.map(operation => {
            const isLocked = PARTNER_ALWAYS_OPERATIONS.includes(operation);
            const checked = isLocked || draft.operations.includes(operation);
            return (
              <label key={operation} className="flex min-h-11 items-start gap-3 text-sm text-[var(--text)]">
                <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={checked} disabled={isLocked || locked}
                  onChange={() => toggleOperation(operation)} />
                <span>{t(`op.${operation}`)}{isLocked && <span className="text-[var(--muted)]"> ({t('always')})</span>}</span>
              </label>
            );
          })}
        </fieldset>
        {draft.operations.includes('drafts.prepare') && <WorkKindChoices value={draft.work} onChange={work => setDraft(current => ({ ...current, work }))} disabled={locked} />}
        <label className="flex min-h-11 items-start gap-3 text-sm text-[var(--text)]">
          <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={draft.addSafe} disabled={locked}
            onChange={event => setDraft(current => ({ ...current, addSafe: event.target.checked }))} />
          <span>{t('safe.label')} <span className="text-[var(--muted)]">{t('safe.note')}</span></span>
        </label>
      </ExpandableSection>

      {grant.oauthFlow !== 'connection_key' && (
        <ExpandableSection title={t('manage.recordThroughApp')} bodyClassName="space-y-2">
          <p className="text-xs text-[var(--muted)]">{t('manage.recordThroughAppNote')}</p>
          <RecordingChoice stored={throughApp} groups={grant.recording?.groups} home={home} busy={locked}
            active={throughAppActive} save={saveThroughApp} />
        </ExpandableSection>
      )}

      <ExpandableSection title={t('manage.details')} bodyClassName="space-y-3">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
          <div><dt className="font-bold text-[var(--text)]">{t('until')}</dt><dd className="text-[var(--muted)]">{dateText(grant.expiresAt)}</dd></div>
          <div><dt className="font-bold text-[var(--text)]">{t('manage.lastUsed')}</dt><dd className="text-[var(--muted)]">{dateText(grant.lastAccessAt)}</dd></div>
          <div><dt className="font-bold text-[var(--text)]">{t('manage.status')}</dt><dd className="text-[var(--muted)]">{stateWord(grant.status)}</dd></div>
          <div><dt className="font-bold text-[var(--text)]">{t('manage.addressAndId')}</dt><dd className="break-all font-mono text-[var(--muted)]">{grant.clientId} · {grant.id}</dd></div>
          <div className="sm:col-span-2"><dt className="font-bold text-[var(--text)]">{t('manage.purpose')}</dt><dd className="text-[var(--muted)]">{grant.purpose}</dd></div>
          <div className="sm:col-span-2"><dt className="font-bold text-[var(--text)]">{t('manage.usage')}</dt>
            <dd className="text-[var(--muted)]">{grant.lastAccessAt
              ? settingsT('connectedAppsPanel.lastAccessTodayRequestsEvidence', {
                value: new Date(grant.lastAccessAt).toLocaleString(screenLocale()),
                requests: grant.usage?.requests ?? 0, requestsPerDay: grant.budget.requestsPerDay,
                evidence: grant.usage?.evidence ?? 0, evidencePerDay: grant.budget.evidencePerDay,
                proposals: grant.usage?.proposals ?? 0, proposalsPerDay: grant.budget.proposalsPerDay,
              })
              : settingsT('connectedAppsPanel.lastAccessNeverTodayRequests', {
                requests: grant.usage?.requests ?? 0, requestsPerDay: grant.budget.requestsPerDay,
                evidence: grant.usage?.evidence ?? 0, evidencePerDay: grant.budget.evidencePerDay,
                proposals: grant.usage?.proposals ?? 0, proposalsPerDay: grant.budget.proposalsPerDay,
              })}</dd>
          </div>
          <div className="sm:col-span-2"><dt className="font-bold text-[var(--text)]">{t('manage.lastError')}</dt>
            <dd className="text-[var(--muted)]">{grant.lastError
              ? settingsT('connectedAppsPanel.lastError', { code: grant.lastError.code, value: new Date(grant.lastError.at).toLocaleString(screenLocale()) })
              : settingsT('connectedAppsPanel.lastErrorNone')}</dd>
          </div>
          <div className="sm:col-span-2"><dt className="font-bold text-[var(--text)]">{t('manage.sourcesAndFields')}</dt>
            <dd className="break-words text-[var(--muted)]">{settingsT('connectedAppsPanel.operationsFields', {
              operations: `${grant.operations.join(', ')}${grant.work ? ` (${grant.work.join(', ')})` : ''}`,
              fields: grant.fields.join(', '),
            })} · {grant.sources.join(', ')}</dd>
          </div>
        </dl>

        {grant.schedules?.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-bold text-[var(--text)]">{settingsT('connectedAppsPanel.schedules', { count: grant.schedules.length })}</p>
            {grant.schedules.map(schedule => (
              <div key={schedule.id} className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
                <span className="font-mono">{settingsT(schedule.enabled ? 'connectedAppsPanel.scheduleActive' : 'connectedAppsPanel.schedulePausedNext', {
                  kind: schedule.kind, frequency: schedule.frequency, time: schedule.timeUtc,
                  next: new Date(schedule.nextRunAt).toLocaleString(screenLocale()),
                })}</span>
                <button type="button" disabled={locked} className="btn-tonal text-xs min-h-7 px-2 disabled:opacity-50"
                  onClick={() => void runSchedule('toggle', schedule.id, schedule.enabled)}>
                  {busyAction === `toggle:${schedule.id}` ? commonT('working') : settingsT(schedule.enabled ? 'connectedAppsPanel.pause' : 'connectedAppsPanel.resume')}
                </button>
                <button type="button" disabled={locked} className="btn-tonal text-xs min-h-7 px-2 text-[var(--neg)] disabled:opacity-50"
                  onClick={() => void runSchedule('delete', schedule.id, schedule.enabled)}>
                  {busyAction === `delete:${schedule.id}` ? commonT('deleting') : settingsT('connectedAppsPanel.delete')}
                </button>
              </div>
            ))}
          </div>
        )}

        {grant.workRequests?.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-bold text-[var(--text)]">{settingsT('connectedAppsPanel.workRequests', { count: grant.workRequests.length })}</p>
            {grant.workRequests.slice(-5).map(request => (
              <p key={request.id} className="text-xs text-[var(--muted)]">
                <span className="font-mono">{request.kind}</span> · {stateWord(request.status)} · {request.about
                  ? `${request.about.vendorName}${request.about.invoiceNumber ? ` ${request.about.invoiceNumber}` : ''}, ${request.about.date}, ${formatCurrency(request.about.amountCents, request.about.currency)}`
                  : settingsT('connectedAppsPanel.evidence', { id: request.evidenceId })}{request.note ? ` · ${request.note}` : ''}
              </p>
            ))}
          </div>
        )}

        <AppRuns runs={grant.runs} />
      </ExpandableSection>

      {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}
      {saved && <p role="status" className="text-sm text-[var(--text)]">{t('change.saved')}</p>}

      <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
        <button type="button" disabled={locked} onClick={() => void disconnect()}
          className="btn-tonal min-h-11 px-4 text-sm text-[var(--neg)] flex items-center gap-2 disabled:opacity-50">
          <Trash2 size={14} aria-hidden="true" /> {t('page.connected.disconnect')}
        </button>
        <button type="button" disabled={locked} aria-busy={saving || undefined} onClick={() => void save()}
          className="btn-primary min-h-11 px-5 text-sm font-bold disabled:opacity-50">
          {saving ? t('change.saving') : t('change.save')}
        </button>
      </div>
    </section>
  );
}
