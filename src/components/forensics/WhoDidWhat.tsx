import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Settings } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { hasRoleAtLeast, useCurrentRole } from '../../hooks/useCurrentRole';
import { useArea } from '../../locales/useArea';
import { recordingAloneWords } from '../../locales/areas/recording-alone';
import { whoDidWhatWords } from '../../locales/areas/who-did-what';
import { commandErrorMessage, runCommand } from '../../lib/runCommand';
import { runNamedCommand } from '../../lib/commandByName';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { guestSession } from '../../lib/db/guestDatabase';
import { cn, formatDate, safeConfirm } from '../../lib/utils';
import { undoableOnce, undoMany } from '../../lib/undoMany';
import { WHAT_KINDS, WHO_ROLES, type Who, type WhoDidWhat as Answer, type WhoRow } from '../../lib/whoDidWhat';
import { EmptyState } from '../ui/EmptyState';
import { PageHeader } from '../ui/PageHeader';
import AuditTrail from './AuditTrail';
import { screenLocale } from '../../lib/monthTitle';

interface Filters { who: string; what: string; q: string }
const NONE: Filters = { who: '', what: '', q: '' };
/** The most changes one draft can hold, so one answer has all of them. */
const DRAFT_LIMIT = 200;

/** The day of a moment on this person's calendar, as the two moments it lies between. */
function dayOf(at: string): { from: string; until: string } {
  const time = new Date(at);
  const from = new Date(time.getFullYear(), time.getMonth(), time.getDate());
  return { from: from.toISOString(), until: new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1).toISOString() };
}
/** What one of them recorded alone on one day: undone together (docs/PLAN.md §21). */
const aloneDay = (row: WhoRow): string | null => row.alone && !Number.isNaN(Date.parse(row.at)) ? `${row.who} ${dayOf(row.at).from}` : null;

/** Light enough to read on in both themes: the page's own chart colours, thinned. */
const tint = (colour: number | undefined): React.CSSProperties | undefined =>
  colour ? { backgroundColor: `color-mix(in srgb, var(--chart-${colour}) 12%, transparent)`, borderColor: `color-mix(in srgb, var(--chart-${colour}) 40%, transparent)` } : undefined;

/**
 * "Who did what" (docs/PLAN.md §21, #1470 E13): the one place to see which person, assistant or connected app made each change.
 * An agent has its own name and light colour; people stay plain. Undo is the record's own action (void, reverse, delete),
 * so the role, the closed month and what depends on the record are checked exactly as on that record's page.
 */
export default function WhoDidWhat() {
  const t = useArea(whoDidWhatWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const [technical, setTechnical] = useState(false);
  // the sample books live in this browser: the server has no history of them
  if (guestSession() || !workspaceId) return <AuditTrail />;
  return (
    <div className={cn('space-y-6', technical && 'h-full flex flex-col')}>
      {technical ? (
        <>
          <div><button type="button" className="btn-tonal min-h-11 px-4 text-sm" onClick={() => setTechnical(false)}>{t('simple')}</button></div>
          <div className="flex-1 min-h-0"><AuditTrail /></div>
        </>
      ) : (
        <>
          <PageHeader title={t('title')} description={t('intro')}>
            <button type="button" className="btn-tonal min-h-11 px-4 text-sm" onClick={() => setTechnical(true)}>{t('technical')}</button>
          </PageHeader>
          <History key={workspaceId} workspaceId={workspaceId} />
        </>
      )}
    </div>
  );
}

/** The settings page with the switches of Flo (`rule`) or of a connected app. */
const switchesOf = (who: Who): string | null => (who.kind === 'flo' ? 'rule' : who.kind === 'app' ? 'developer' : null);
const openSettings = (page: string) => { const ui = useUIStore.getState(); ui.setActiveSettingsTab(page as never); ui.setActiveTab('settings'); };

function History({ workspaceId }: { workspaceId: string }) {
  const t = useArea(whoDidWhatWords);
  const mayDo = useArea(recordingAloneWords);
  const role = useCurrentRole();
  const canUndo = hasRoleAtLeast(role, 'bookkeeper');
  const isOwner = role === 'owner';
  const [filters, setFilters] = useState<Filters>(NONE);
  const [typed, setTyped] = useState('');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [failed, setFailed] = useState(false);
  const newest = useRef(0);
  // one thing at a time: nothing else can be pressed while an undo runs
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; count: number } | null>(null);
  const running = useRef(false);
  const act = (work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true; setBusy(true);
    void work().finally(() => { running.current = false; setBusy(false); });
  };

  const ask = useCallback((more: Record<string, string>) => {
    const search = new URLSearchParams(Object.entries(more).filter(([, value]) => value));
    return runCommand<{ data: Answer }>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/who-did-what?${search.toString()}` }).then(body => body.data);
  }, [workspaceId]);

  const load = useCallback(async (after?: string) => {
    const mine = ++newest.current;
    try {
      const found = await ask({ ...filters, after: after ?? '' });
      if (mine !== newest.current) return;
      setAnswer(before => after && before ? { ...found, rows: [...before.rows, ...found.rows] } : found);
      setFailed(false);
    } catch (err) {
      console.warn('[WhoDidWhat] not loaded:', err);
      if (mine === newest.current) setFailed(true);
    }
  }, [ask, filters]);

  useEffect(() => { void Promise.resolve().then(() => load()); }, [load]);
  useEffect(() => {
    const wait = setTimeout(() => setFilters(now => now.q === typed.trim() ? now : { ...now, q: typed.trim() }), 300);
    return () => clearTimeout(wait);
  }, [typed]);

  const actors = useMemo(() => new Map((answer?.who ?? []).map(who => [who.key, who])), [answer]);
  const nameOf = (who: Who | undefined): string => {
    if (!who) return t('unnamed');
    if (who.kind === 'flo') return t('flo');
    if (who.kind === 'self') return t('self');
    if (who.kind === 'api') return who.name ? t('api.named', { name: who.name }) : t('api');
    return who.name || t('unnamed');
  };
  const people = [...actors.values()].filter(who => who.kind === 'person');
  const others = [...actors.values()].filter(who => who.kind !== 'person');
  const agents = others.filter(who => who.colour);
  const narrowed = Boolean(filters.who || filters.what || filters.q);
  const clear = () => { setTyped(''); setFilters(NONE); };

  const undoRow = (row: WhoRow) => runNamedCommand(row.undo!.command, row.undo!.input, { workspaceId, operationId: `undo:${row.id}` });
  const undo = async (row: WhoRow) => {
    if (!row.undo || !safeConfirm(t('undo.ask', { what: row.text }))) return;
    try { await undoRow(row); toast.success(t('undo.done')); }
    catch (err) { toast.error(t('undo.failed', { reason: commandErrorMessage(err, uiLanguageNow()) })); }
    await load();
  };
  const undoDraft = async (draftId: string) => {
    try {
      // the whole draft, whatever is filtered here; the server lists the newest first
      const rows = undoableOnce((await ask({ draft: draftId, limit: String(DRAFT_LIMIT) })).rows);
      if (!rows.length) { toast.info(t('undoAll.none')); return; }
      if (!safeConfirm(t('undoAll.ask', { count: rows.length }))) return;
      const { done, reason } = await undoMany(rows, undoRow, { keepGoing: false, onDone: now => setProgress({ done: now, count: rows.length }) });
      if (reason === undefined) toast.success(t('undoAll.done', { count: done }));
      else toast.error(t('undoAll.partly', { done, count: rows.length, reason: commandErrorMessage(reason, uiLanguageNow()) }));
    } catch (err) { toast.error(t('undo.failed', { reason: commandErrorMessage(err, uiLanguageNow()) })); }
    finally { setProgress(null); }
    await load();
  };
  /** Everything one agent, or the daily work, recorded alone on one day. Records of a day stand on their own, so what is refused stays and the rest goes on. */
  const undoDay = async (day: WhoRow) => {
    const date = formatDate(new Date(day.at));
    try {
      const all: WhoRow[] = [];
      for (let after: string | undefined = ''; after !== undefined;) {
        const page: Answer = await ask({ who: day.who, alone: '1', ...dayOf(day.at), limit: String(DRAFT_LIMIT), after });
        all.push(...page.rows); after = page.next;
      }
      const rows = undoableOnce(all);
      if (!rows.length) { toast.info(t('undoDay.none')); return; }
      const rest = all.filter(row => !row.undo && !row.undone).length;
      const name = nameOf(actors.get(day.who));
      const question = t(rows.length === 1 ? 'undoDay.ask.one' : 'undoDay.ask', { count: rows.length, name, day: formatDate(date) });
      if (!safeConfirm(rest ? `${question} ${t('undoDay.rest', { count: rest })}` : question)) return;
      const { done, stayed, reason } = await undoMany(rows, undoRow, { keepGoing: true, onDone: now => setProgress({ done: now, count: rows.length }) });
      if (reason === undefined) toast.success(t('undoAll.done', { count: done }));
      else toast.error(t('undoDay.partly', { done, stayed, reason: commandErrorMessage(reason, uiLanguageNow()) }));
    } catch (err) { toast.error(t('undo.failed', { reason: commandErrorMessage(err, uiLanguageNow()) })); }
    finally { setProgress(null); }
    await load();
  };
  // the button stands once a day, on the newest row, and only when there is more than one thing to undo
  const days = new Map<string, WhoRow[]>();
  for (const row of undoableOnce(answer?.rows ?? [])) { const day = aloneDay(row); if (day) days.set(day, [...(days.get(day) ?? []), row]); }
  const firstOfDay = new Set([...days.values()].filter(rows => rows.length > 1).map(rows => rows[0].id));

  return (
    <>
      {agents.length > 0 && (
        <section aria-labelledby="who-agents" className="space-y-2">
          <h2 id="who-agents" className="text-sm font-semibold text-[var(--text)]">{t('agents')}</h2>
          <ul className="flex flex-wrap gap-2">
            {agents.map(who => (
              <li key={who.key} className="flex items-stretch gap-1">
                <button type="button" aria-pressed={filters.who === who.key} aria-label={t('only', { name: nameOf(who) })} style={tint(who.colour)}
                  onClick={() => setFilters(now => ({ ...now, who: now.who === who.key ? '' : who.key }))}
                  className={cn('option-state min-h-11 rounded-lg border px-3 py-2 text-start text-sm text-[var(--text)]', filters.who === who.key && 'ring-2 ring-[var(--focus)]')}>
                  <span className="block font-semibold"><bdi>{nameOf(who)}</bdi></span>
                  <span className="block text-xs text-[var(--muted)]">
                    {[who.count === 1 ? t('did.one') : t('did.many', { count: who.count }), who.waiting ? t('waiting', { count: who.waiting }) : '',
                      who.corrected ? t('corrected', { count: who.corrected, all: who.accepted ?? who.corrected }) : '', who.refused ? t('refused', { count: who.refused }) : '', who.stopped ? t('stopped') : ''].filter(Boolean).join(' · ')}
                  </span>
                </button>
                {isOwner && switchesOf(who) && <button type="button" aria-label={mayDo('switches', { name: nameOf(who) })} title={mayDo('switches', { name: nameOf(who) })}
                  onClick={() => openSettings(switchesOf(who)!)}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"><Settings aria-hidden="true" size={16} /></button>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <select aria-label={t('filter.who')} className="input-field min-h-11 text-sm" value={filters.who} onChange={e => setFilters(now => ({ ...now, who: e.target.value }))}>
          <option value="">{t('filter.everyone')}</option>
          <optgroup label={t('filter.people')}>
            {people.map(who => <option key={who.key} value={who.key}>{[nameOf(who), roleName(who.role, t)].filter(Boolean).join(' · ')}</option>)}
          </optgroup>
          <optgroup label={t('filter.roles')}>
            {WHO_ROLES.map(role => <option key={role} value={`role:${role}`}>{t(`role.${role}`)}</option>)}
          </optgroup>
          {others.length > 0 && (
            <optgroup label={t('filter.others')}>
              {others.map(who => <option key={who.key} value={who.key}>{nameOf(who)}</option>)}
            </optgroup>
          )}
        </select>
        <select aria-label={t('filter.what')} className="input-field min-h-11 text-sm" value={filters.what} onChange={e => setFilters(now => ({ ...now, what: e.target.value }))}>
          <option value="">{t('what.all')}</option>
          {WHAT_KINDS.map(what => <option key={what} value={what}>{t(`what.${what}`)}</option>)}
        </select>
        <input type="search" aria-label={t('search')} placeholder={t('search')} className="input-field min-h-11 text-sm" value={typed} maxLength={100} onChange={e => setTyped(e.target.value)} />
      </div>
      {failed && (
        <p role="alert" className="flex flex-wrap items-center gap-3 text-sm text-[var(--text)]">
          {t('failed')} <button type="button" className="btn-tonal min-h-11 px-4" onClick={() => void load()}>{t('again')}</button>
        </p>
      )}
      {!answer && !failed && <p role="status" className="text-sm text-[var(--muted)]">{t('loading')}</p>}
      {answer && answer.rows.length === 0 && (
        <EmptyState title={narrowed ? t('noMatch') : t('empty')} description={narrowed ? t('noMatch.help') : t('intro')}
          actionLabel={narrowed ? t('clear') : undefined} onAction={narrowed ? clear : undefined} />
      )}
      <p role="status" className="text-sm text-[var(--text)] empty:hidden">{progress ? t('undoing', progress) : ''}</p>
      <ul className="space-y-2">
        {answer?.rows.map((row, index) => (
          <Row key={row.id} row={row} who={actors.get(row.who)} name={nameOf(actors.get(row.who))} canUndo={canUndo} busy={busy} onUndo={target => act(() => undo(target))}
            onUndoDraft={row.draft && row.draft.changes > 1 && answer.rows.findIndex(other => other.draft?.id === row.draft!.id) === index ? id => act(() => undoDraft(id)) : undefined}
            onUndoDay={firstOfDay.has(row.id) ? target => act(() => undoDay(target)) : undefined} />
        ))}
      </ul>
      {answer?.next && <button type="button" className="btn-tonal min-h-11 px-4 text-sm" disabled={busy} onClick={() => act(() => load(answer.next))}>{t('more')}</button>}
    </>
  );
}

type Words = ReturnType<typeof useArea<Parameters<typeof whoDidWhatWords.t>[0]>>;
function roleName(role: string | undefined, t: Words): string {
  const known = WHO_ROLES.find(name => name === role);
  return known ? t(`as.${known}`) : '';
}

function Row({ row, who, name, canUndo, busy, onUndo, onUndoDraft, onUndoDay }: {
  row: WhoRow; who: Who | undefined; name: string; canUndo: boolean; busy: boolean; onUndo: (row: WhoRow) => void;
  /** set on the first row of a draft that made several changes */
  onUndoDraft?: (draftId: string) => void;
  /** set on the newest row of a day on which this one recorded several things alone */
  onUndoDay?: (row: WhoRow) => void;
}) {
  const t = useArea(whoDidWhatWords);
  const time = new Date(row.at);
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-[var(--line)] bg-[var(--surface)] p-3 sm:flex-row sm:items-center sm:justify-between" style={tint(who?.colour)}>
      <div className="min-w-0 text-sm">
        <p className="break-words text-[var(--text)]">{row.text}</p>
        <p className="text-xs text-[var(--muted)]">
          <bdi className="font-semibold text-[var(--text)]">{name}</bdi>
          {row.yes && <> · {t(who?.kind === 'self' ? 'turnedOn' : 'yes', { name: row.yes })}</>}
          {!Number.isNaN(time.getTime()) && <> · <time dateTime={row.at} className="inline-block" dir="auto">{formatDate(time)} {time.toLocaleTimeString(screenLocale(), { hour: '2-digit', minute: '2-digit' })}</time></>}
          {row.undone && <> · <strong>{t('undone')}</strong></>}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        {row.record && !row.undone && <button type="button" className="btn-tonal min-h-11 px-3 text-sm" aria-label={t('openFor', { what: row.text })} onClick={() => useUIStore.getState().openRecord(row.record!)}>{t('open')}</button>}
        {canUndo && row.undo && <button type="button" className="btn-tonal min-h-11 px-3 text-sm" disabled={busy} aria-label={t('undoFor', { what: row.text })} onClick={() => onUndo(row)}>{t('undo')}</button>}
        {canUndo && onUndoDraft && row.draft && <button type="button" className="btn-tonal min-h-11 px-3 text-sm" disabled={busy} onClick={() => onUndoDraft(row.draft!.id)}>{t('undoAll', { count: row.draft.changes })}</button>}
        {canUndo && onUndoDay && <button type="button" className="btn-tonal min-h-11 px-3 text-sm" disabled={busy} onClick={() => onUndoDay(row)}>{t('undoDay', { day: formatDate(time) })}</button>}
      </div>
    </li>
  );
}
