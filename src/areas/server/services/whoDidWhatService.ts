/**
 * The page "Who did what" (docs/PLAN.md §21, #1470 E13). Reads the audit trail and groups it by who did a thing. Who that
 * was comes only from what the server wrote on the row itself (`details.entryOrigin` and the signed-in person), never from a
 * request. Every member may read the audit trail already; this shows the same rows. It writes nothing: undoing is the
 * record's own command, run by the browser as the person who presses it.
 */
import { z } from 'zod';
import type { Firestore } from '../db/firestore';
import { entryOriginOf } from '../../lib/entryOrigin';
import { workspaceRole } from '../../lib/periodLock';
import {
  AGENT_COLOURS, recordOf, undoOf, WHAT_KINDS, WHAT_TYPES, WHO_ROLES,
  type UndoTarget, type Who, type WhoDidWhat, type WhoKind, type WhoRow,
} from '../../lib/whoDidWhat';
import { AGENT_GRANTS_COLLECTION, type AgentGrantRecord } from '../auth/agentGrant';

const PAGE = 50;
export const whoDidWhatQuery = z.object({
  /** one actor's key, or `role:<role>` for everyone with that role */
  who: z.string().trim().min(1).max(300).optional(),
  what: z.enum(WHAT_KINDS).optional(),
  q: z.string().trim().max(100).optional(),
  /** only what came from this draft */
  draft: z.string().trim().min(1).max(100).optional(),
  /** only what was recorded without a person's yes */
  alone: z.literal('1').optional(),
  /** from this moment, and before that one */
  from: z.iso.datetime().optional(),
  until: z.iso.datetime().optional(),
  after: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
}).strict();
export type WhoDidWhatQuery = z.infer<typeof whoDidWhatQuery>;

const ORIGIN = `data->'details'->'entryOrigin'`;
/** Older rows say only the app's name, so they keep a key of their own. */
const WHO = `case ${ORIGIN}->>'via'
  when 'app_draft' then 'app:' || coalesce(${ORIGIN}->>'appId', ${ORIGIN}->>'app', '')
  when 'app_record' then 'app:' || coalesce(${ORIGIN}->>'appId', ${ORIGIN}->>'app', '')
  when 'flo_draft' then 'flo' when 'flo_record' then 'flo'
  when 'api' then 'api:' || coalesce(${ORIGIN}->>'app', '')
  when 'auto_match' then 'self' when 'auto_rule' then 'self' when 'recurring' then 'self' when 'system' then 'self'
  else case when coalesce(data->>'uid', '') in ('', 'system') then 'self' else 'person:' || (data->>'uid') end end`;

/** Recorded without a person's yes, by a switch or a rule the owner turned on. */
const ALONE = ['auto_match', 'auto_rule', 'app_record', 'flo_record'];

const kindOf = (key: string): WhoKind => (key.includes(':') ? key.slice(0, key.indexOf(':')) : key) as WhoKind;
const after = (key: string) => key.slice(key.indexOf(':') + 1);
const like = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

interface LogRow { id: string; data: Record<string, unknown>; who: string }

/** Records an undo would change that are already gone, voided or reversed. */
async function undoneTargets(db: Firestore, workspaceId: string, targets: readonly UndoTarget[]): Promise<Set<string>> {
  const undone = new Set<string>();
  for (const collection of new Set(targets.map(target => target.collection))) {
    const ids = [...new Set(targets.filter(target => target.collection === collection).map(target => target.id))];
    const live = await db.readRows<{ id: string }>(`select id from ${db.tableSource(collection)} where workspace_id = $1 and id = any($2)
      and coalesce(data->>'status', '') <> 'void' and coalesce(data->>'reversalEventId', '') = '' and coalesce(data->>'deletedAt', '') = ''
      and coalesce(data->>'isDeleted', '') <> 'true'`, [workspaceId, ids]);
    const alive = new Set(live.map(row => row.id));
    for (const id of ids) if (!alive.has(id)) undone.add(`${collection}/${id}`);
  }
  return undone;
}

async function actors(db: Firestore, workspaceId: string, workspace: Record<string, unknown>, now: number): Promise<Who[]> {
  const [seen, grants, drafts] = await Promise.all([
    db.readRows<{ who: string; n: number; last: string; email: string | null; app: string | null }>(`select who, count(*)::int as n, max(at) as last,
      (array_agg(email order by at desc) filter (where email <> ''))[1] as email, (array_agg(app order by at desc) filter (where app <> ''))[1] as app
      from (select ${WHO} as who, data->>'timestamp' as at, data->>'email' as email, ${ORIGIN}->>'app' as app from ${db.tableSource('auditLogs')} where workspace_id = $1) seen group by who`, [workspaceId]),
    db.collection(AGENT_GRANTS_COLLECTION).where('workspaceId', '==', workspaceId).get(),
    // counts only: what is inside a draft stays with the person it belongs to
    db.pool.query<{ app: string | null; name: string | null; waiting: number; refused: number; accepted: number; corrected: number }>(`select st.preview->>'submittedAppId' as app, st.preview->>'submittedApp' as name,
      count(*) filter (where st.state in ('pending', 'needs-recheck', 'failed') and s.status = 'open' and s.expires_at > statement_timestamp())::int as waiting,
      count(*) filter (where st.state = 'rejected')::int as refused, count(*) filter (where st.state = 'accepted')::int as accepted,
      count(*) filter (where st.state = 'accepted' and st.preview ? 'beforePerson')::int as corrected
      from sandbox.sandboxes s join sandbox."sandboxSteps" st on st.sandbox_id = s.id where s.workspace_id = $1 group by 1, 2`, [workspaceId]),
  ]);
  const list = new Map<string, Who>();
  const known = grants.docs.map(doc => doc.data() as AgentGrantRecord).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  known.forEach((grant, index) => list.set(`app:${grant.id}`, {
    key: `app:${grant.id}`, kind: 'app', name: grant.clientName, colour: 2 + index % (AGENT_COLOURS - 1), count: 0,
    ...(grant.status !== 'active' || Date.parse(grant.expiresAt) <= now ? { stopped: true as const } : {}),
  }));
  for (const row of seen) {
    const kind = kindOf(row.who);
    const uid = kind === 'person' ? after(row.who) : '';
    const inBooks = uid && (workspace.uid === uid || Object.hasOwn((workspace.roles ?? {}) as object, uid));
    const base: Who = list.get(row.who) ?? { key: row.who, kind, name: kind === 'person' ? row.email || uid.slice(0, 8) : row.app ?? '', count: 0, ...(kind === 'flo' ? { colour: 1 } : {}),
      ...(kind === 'app' ? { stopped: true as const } : {}) };
    list.set(row.who, { ...base, count: row.n, lastAt: row.last, ...(inBooks ? { role: workspaceRole(workspace as never, uid) } : {}) });
  }
  for (const row of drafts.rows) {
    if (!row.waiting && !row.refused && !row.accepted) continue;
    const key = row.app ? `app:${row.app}` : row.name ? `app:${row.name}` : 'flo';
    const who = list.get(key) ?? { key, kind: kindOf(key), name: row.name ?? '', count: 0, ...(key === 'flo' ? { colour: 1 } : {}) };
    list.set(key, { ...who, waiting: (who.waiting ?? 0) + row.waiting, refused: (who.refused ?? 0) + row.refused,
      accepted: (who.accepted ?? 0) + row.accepted, corrected: (who.corrected ?? 0) + row.corrected });
  }
  return [...list.values()].sort((a, b) => (b.lastAt ?? '') < (a.lastAt ?? '') ? -1 : 1);
}

export async function whoDidWhat(db: Firestore, workspaceId: string, query: WhoDidWhatQuery, now = Date.now()): Promise<WhoDidWhat> {
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() ?? {};
  const params: unknown[] = [workspaceId];
  const put = (value: unknown) => `$${params.push(value)}`;
  const where: string[] = [];
  const role = WHO_ROLES.find(name => query.who === `role:${name}`);
  if (role) {
    const people = [...new Set([String(workspace.uid ?? ''), ...Object.keys((workspace.roles ?? {}) as object)])].filter(uid => uid && workspaceRole(workspace as never, uid) === role);
    where.push(`who = any(${put(people.map(uid => `person:${uid}`))})`);
  } else if (query.who) where.push(`who = ${put(query.who)}`);
  if (query.what) {
    const types = query.what === 'other' ? Object.values(WHAT_TYPES).flat() : WHAT_TYPES[query.what];
    where.push(`${query.what === 'other' ? 'not ' : ''}coalesce(data->>'entityType', '') = any(${put(types)})`);
  }
  if (query.q) { const at = put(like(query.q)); where.push(`(data->'details'->>'description' ilike ${at} or data->>'email' ilike ${at} or data->>'action' ilike ${at})`); }
  if (query.draft) where.push(`${ORIGIN}->'from'->>'kind' = 'draft' and ${ORIGIN}->'from'->>'id' = ${put(query.draft)}`);
  if (query.alone) where.push(`${ORIGIN}->>'via' = any(${put(ALONE)})`);
  // the stored moment is always UTC with milliseconds, so it is compared in the same form
  if (query.from) where.push(`data->>'timestamp' >= ${put(new Date(query.from).toISOString())}`);
  if (query.until) where.push(`data->>'timestamp' < ${put(new Date(query.until).toISOString())}`);
  if (query.after) {
    const cut = query.after.indexOf('|');
    const at = put(query.after.slice(0, Math.max(cut, 0)));
    where.push(`(data->>'timestamp' < ${at} or (data->>'timestamp' = ${at} and id > ${put(query.after.slice(cut + 1))}))`);
  }
  const limit = query.limit ?? PAGE;
  const [who, found] = await Promise.all([
    actors(db, workspaceId, workspace, now),
    db.readRows<LogRow>(`select id, data, who from (select id, data, ${WHO} as who from ${db.tableSource('auditLogs')} where workspace_id = $1) logs
      ${where.length ? `where ${where.join(' and ')}` : ''} order by data->>'timestamp' desc, id limit ${put(limit + 1)}`, params),
  ]);
  const logs = found.slice(0, limit);
  const draftIds = [...new Set(logs.map(row => draftOf(row)).filter((id): id is string => Boolean(id)))];
  const changes = new Map((draftIds.length === 0 ? [] : await db.readRows<{ id: string; n: number }>(`select ${ORIGIN}->'from'->>'id' as id, count(*)::int as n from ${db.tableSource('auditLogs')}
    where workspace_id = $1 and ${ORIGIN}->'from'->>'kind' = 'draft' and ${ORIGIN}->'from'->>'id' = any($2) group by 1`, [workspaceId, draftIds])).map(row => [row.id, row.n]));
  const undo = new Map(logs.map(row => [row.id, undoOf({ action: text(row.data.action), entityType: text(row.data.entityType), entityId: text(row.data.entityId), paymentId: detailsOf(row).paymentId, transactionId: detailsOf(row).transactionId, entryDate: detailsOf(row).entryDate })]));
  const undone = await undoneTargets(db, workspaceId, [...undo.values()].filter((target): target is UndoTarget => Boolean(target)));
  const rows = logs.map((row): WhoRow => {
    const { data } = row;
    const details = detailsOf(row);
    const target = undo.get(row.id);
    const draft = draftOf(row);
    const origin = entryOriginOf(details);
    const agent = row.who === 'flo' || row.who.startsWith('app:') || origin?.via === 'auto_match' || origin?.via === 'auto_rule' || origin?.via === 'app_record';
    const record = recordOf(text(data.entityType), text(data.entityId));
    return {
      id: row.id, at: text(data.timestamp), who: row.who, action: text(data.action), text: text(details.description) || text(data.entityId),
      // Work recorded by the owner's switch is the app's or Flo's own work, never a person's “said yes”.
      ...(agent && origin?.via !== 'app_record' && origin?.via !== 'flo_record' && text(data.email || data.uid) ? { yes: text(data.email) || text(data.uid).slice(0, 8) } : {}),
      ...(record ? { record } : {}),
      ...(origin && ALONE.includes(origin.via) ? { alone: true as const } : {}),
      ...(draft ? { draft: { id: draft, changes: changes.get(draft) ?? 1 } } : {}),
      ...(target && undone.has(`${target.collection}/${target.id}`) ? { undone: true as const } : target ? { undo: { command: target.command, input: target.input } } : {}),
    };
  });
  const last = logs.at(-1);
  return { who, rows, ...(found.length > limit && last ? { next: `${text(last.data.timestamp)}|${last.id}` } : {}) };
}

const text = (value: unknown): string => typeof value === 'string' ? value : '';
const detailsOf = (row: LogRow) => (row.data.details && typeof row.data.details === 'object' ? row.data.details : {}) as Record<string, unknown>;
function draftOf(row: LogRow): string | undefined {
  const from = entryOriginOf(detailsOf(row))?.from;
  return from?.kind === 'draft' && typeof from.id === 'string' ? from.id : undefined;
}
