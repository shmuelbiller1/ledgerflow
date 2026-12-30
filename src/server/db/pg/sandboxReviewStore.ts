import type { Decision } from '../../services/rememberedDecisions';
import type { CommandPreview } from '../../commands/types';
import type { EffectIntent } from '../../services/sandboxEffects';
import type { RecordRef, RecordVersion } from './commandStage';
import { quoteIdent, type Runner } from './sql';

export interface SandboxBinding { id: string; workspaceId: string; personId: string }
export type StepState = 'pending' | 'accepted' | 'rejected' | 'needs-recheck' | 'failed' | 'undone';
export interface StepPreview extends CommandPreview {
  effects: EffectIntent[];
  entityId?: string;
  ledgerHash?: string;
  /** the posting a command decides without ledger rows (a revaluation's dates and lines), hashed */
  postingBasis?: string;
  effectiveDate?: string;
  provisionalNumber?: string;
  allocatedIds: Record<string, string>;
  /** The input first proposed by the assistant, kept after a person edits the step. */
  originalInput?: unknown;
  /** The choices (account, tax code) the step had before a person's edit, to notice a correction; never set by an assistant's own edit. */
  beforePerson?: Decision[];
  /** Kept once the step is accepted: a person changed it before. */
  changedByPerson?: true;
  /** The connected app that sent this step, as named when the person allowed it; set by the server only. */
  submittedApp?: string;
  submittedAppId?: string;
  /** The call of that app the step came with (agentPrepare.ts); set by the server only. */
  submittedDraft?: string;
  /** The month this change belongs to is closed: kept as a question for the owner, never recorded until it is opened. */
  closedMonth?: true;
}
export interface StoredStep {
  id: string;
  position: number;
  command: string;
  /** FLO-Q: the turn attempt that drafted this step, when a claimed assistant turn did. */
  attemptId?: string | null;
  input: unknown;
  recordIds: RecordRef[];
  dependencies: RecordVersion[];
  preview: StepPreview;
  state: StepState;
  failureReason: string | null;
  inverse: { command: string; input: unknown } | null;
}
export const MAX_PENDING_STEPS = 200;
const MAX_OPEN_SANDBOXES = 3;
const MAX_OPEN_DRAFT_BYTES = 50_000_000;
export const isUnresolved = (step: StoredStep) => step.state !== 'accepted' && step.state !== 'rejected' && step.state !== 'undone';

/** The name of the connected app this draft belongs to, or null: `s` is a row of sandbox.sandboxes. */
const APP_OF_DRAFT = `(select g.data->>'clientName' from public."agentGrants" g where g.workspace_id = s.workspace_id and g.data->>'openSandboxId' = s.id::text limit 1)`;

/**
 * A person may have three drafts of their own open. A connected app has one running draft, which is not one of the three
 * (`forApp`; `chooseProposalSandbox` lets each connection hold only one at a time).
 */
export async function createBinding(runner: Runner, binding: SandboxBinding, forApp = false): Promise<'created' | 'person-limit' | 'workspace-limit'> {
  if (await openDraftBytes(runner, binding.workspaceId, binding.id) >= MAX_OPEN_DRAFT_BYTES) return 'workspace-limit';
  // Predicate reads and writes share the serializable batch: concurrent creates cannot exceed the cap.
  const res = await runner.query(`insert into sandbox.sandboxes (id, workspace_id, person_id)
    select $1, $2, $3 where $5 or (select count(*) from sandbox.sandboxes s
      where s.person_id = $3 and s.status = 'open' and s.expires_at > statement_timestamp() and ${APP_OF_DRAFT} is null) < $4`,
  [binding.id, binding.workspaceId, binding.personId, MAX_OPEN_SANDBOXES, forApp]);
  return res.rowCount === 1 ? 'created' : 'person-limit';
}

/**
 * Drafts of one workspace take turns: they share its storage limit. Locks this draft's row and those of the workspace's
 * other open drafts, always in the same order, and never the real workspace or books. See `updateBinding`.
 */
export async function lockBinding(runner: Runner, binding: SandboxBinding): Promise<boolean> {
  const { rows } = await runner.query<{ id: string; person: string }>(`select id, person_id as person from sandbox.sandboxes
    where workspace_id = $1 and status = 'open' and expires_at > statement_timestamp() order by id for update`, [binding.workspaceId]);
  return rows.some(row => row.id === binding.id && row.person === binding.personId);
}

export async function stepsOf(runner: Runner, id: string): Promise<StoredStep[]> {
  return (await runner.query<StoredStep>(`select id, position, command_name as command, input, state, preview, inverse,
    record_ids as "recordIds", dependencies, failure_reason as "failureReason", attempt_id as "attemptId"
    from sandbox."sandboxSteps" where sandbox_id = $1 order by position`, [id])).rows;
}

export async function saveStep(runner: Runner, id: string, step: StoredStep): Promise<void> {
  await runner.query(`insert into sandbox."sandboxSteps"
    (sandbox_id, id, position, command_name, input, record_ids, dependencies, preview, state, failure_reason, inverse, attempt_id)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
    on conflict (sandbox_id, id) do update set position = excluded.position, input = excluded.input,
      record_ids = excluded.record_ids, dependencies = excluded.dependencies, preview = excluded.preview,
      state = excluded.state, failure_reason = excluded.failure_reason, inverse = excluded.inverse,
      attempt_id = coalesce(excluded.attempt_id, sandbox."sandboxSteps".attempt_id)`, [id, step.id,
    step.position, step.command, JSON.stringify(step.input), JSON.stringify(step.recordIds), JSON.stringify(step.dependencies),
    JSON.stringify(step.preview), step.state, step.failureReason, step.inverse ? JSON.stringify(step.inverse) : null,
    step.attemptId ?? null]);
}

/** `overlay`: every overlay table (one per document table in public), read once from the catalogue. */
let tableCache: { overlay: string[]; writable: string[] } | undefined;
async function tables(runner: Runner): Promise<NonNullable<typeof tableCache>> {
  if (!tableCache) {
    // Every overlay table, and whether the sandbox role may read its live base. A draft write
    // copies the live row's version first, so a table the role cannot read cannot be drafted.
    const { rows } = await runner.query<{ table_name: string; book: boolean }>(`select table_name,
      has_table_privilege('lf_sandbox', format('public.%I', table_name), 'SELECT') as book
      from information_schema.tables where table_schema = 'sandbox' and table_type = 'BASE TABLE'
      and table_name not in ('sandboxes', 'sandboxSteps') order by table_name`);
    tableCache = { overlay: rows.map(row => row.table_name),
      writable: rows.filter(row => row.book).map(row => row.table_name) };
  }
  return tableCache;
}
/** The tables a draft step may write: the books the sandbox role can read. Drafted stock moves get a provisional `dbSeq` (migration 20261120090000). */
export const draftWritableTables = async (runner: Runner): Promise<string[]> => (await tables(runner)).writable;

/**
 * The overlay tables this draft's own steps wrote: every step stores the records it writes. Reading the other tables
 * is not free: at SERIALIZABLE PostgreSQL locks the whole index of an empty table, so any other draft writing its first
 * row there would conflict with this one (40001, #1470 H10).
 */
async function draftedTables(runner: Runner): Promise<string[]> {
  const { rows } = await runner.query<{ name: string }>(`select distinct ref->>'collectionId' as name
    from sandbox."sandboxSteps", jsonb_array_elements(dependencies) ref
    where sandbox_id = sandbox.active_id() and ref->'written' = 'true'::jsonb`);
  // the workspace's row holds its plan and roles: a draft copy of it never outlives a rebuild, whoever wrote it
  const wrote = new Set(['workspaces', ...rows.map(row => row.name)]);
  // the entries' trigger copies their lines
  if (wrote.has('transactions')) wrote.add('transaction_lines');
  return (await tables(runner)).overlay.filter(name => wrote.has(name));
}

/** Call before the draft's steps are saved again: they name the tables to clear. */
export async function clearDraft(runner: Runner): Promise<void> {
  for (const id of await draftedTables(runner)) {
    await runner.query(`delete from sandbox.${quoteIdent(id)} where sandbox_id = sandbox.active_id()`);
  }
}

export async function draftBytes(runner: Runner): Promise<number> {
  const sources = [...(await draftedTables(runner)).map(id => `sandbox.${quoteIdent(id)}`), 'sandbox."sandboxSteps"'];
  const sums = sources.map(source => `select coalesce(sum(pg_column_size(to_jsonb(r))), 0) as n from ${source} r where sandbox_id = sandbox.active_id()`);
  const { rows: [row] } = await runner.query<{ bytes: string }>(`select sum(n) as bytes from (${sums.join(' union all ')}) sizes`);
  return Number(row?.bytes ?? 0);
}

async function openDraftBytes(runner: Runner, workspaceId: string, except: string): Promise<number> {
  const { rows: [row] } = await runner.query<{ used: string }>(`select coalesce(sum(overlay_bytes), 0) as used
    from sandbox.sandboxes where workspace_id = $1 and id <> $2 and status = 'open' and expires_at > statement_timestamp()`, [workspaceId, except]);
  return Number(row.used);
}

/** False when the workspace's drafts would pass the storage limit. */
export async function updateBinding(runner: Runner, binding: SandboxBinding, bytes: number, elapsedMs: number, closed = false): Promise<boolean> {
  if (!closed && await openDraftBytes(runner, binding.workspaceId, binding.id) + bytes > MAX_OPEN_DRAFT_BYTES) return false;
  // Writes the row of every open draft of the workspace, changed or not: a save that started meanwhile added up old
  // sizes, so it must meet a changed row and start again on a new snapshot.
  await runner.query(`update sandbox.sandboxes set
      overlay_bytes = case when id = $1 then $2 else overlay_bytes end,
      last_rebuild_ms = case when id = $1 then $3 else last_rebuild_ms end,
      status = case when id = $1 then $4 else status end
    where id = $1 or (workspace_id = $5 and status = 'open' and expires_at > statement_timestamp())`,
  [binding.id, bytes, elapsedMs, closed ? 'closed' : 'open', binding.workspaceId]);
  return true;
}

/** A connected app keeps adding to its running draft, so new work always has the full seven days. */
export async function keepDraftOpen(runner: Runner, id: string): Promise<void> {
  await runner.query(`update sandbox.sandboxes set expires_at = greatest(expires_at, statement_timestamp() + interval '7 days') where id = $1`, [id]);
}

export async function boundWorkspace(runner: Runner, workspaceId: string): Promise<Record<string, unknown> | undefined> {
  const { rows: [row] } = await runner.query<{ data: Record<string, unknown> }>('select data from public."workspaces" where id = $1', [workspaceId]);
  return row?.data;
}

/** Whether an open, unexpired sandbox with this binding exists (a read; no lock). */
export async function ownsOpenSandbox(runner: Runner, binding: SandboxBinding): Promise<boolean> {
  const res = await runner.query(`select 1 from sandbox.sandboxes
    where id = $1 and workspace_id = $2 and person_id = $3 and status = 'open' and expires_at > statement_timestamp()`,
  [binding.id, binding.workspaceId, binding.personId]);
  return res.rowCount === 1;
}

export interface OpenSandboxSummary { id: string; createdAt: string; expiresAt: string; pendingSteps: number; app?: string }

/** Keys of unresolved steps in one person's open sandboxes: where the run view may show a review link. */
export async function openSandboxStepKeys(runner: Runner, workspaceId: string, personId: string): Promise<Set<string>> {
  const { rows } = await runner.query<{ sandboxId: string; stepId: string }>(`
    select s.id as "sandboxId", st.id as "stepId" from sandbox.sandboxes s
    join sandbox."sandboxSteps" st on st.sandbox_id = s.id
    where s.workspace_id = $1 and s.person_id = $2 and s.status = 'open' and s.expires_at > statement_timestamp()
      and st.state not in ('accepted', 'rejected', 'undone')`, [workspaceId, personId]);
  return new Set(rows.map(row => `${row.sandboxId}\u001f${row.stepId}`));
}

/**
 * TB-18 (#2086): the drafts waiting for a person in these books **from a connected app** — the figure the review pause
 * is measured by. A draft is one prepared batch, up to 50 steps under one draft id, and the pause counts drafts: a
 * connection that leaves one 50-step draft has left one draft, not fifty. A person's own sandbox (or Flo's) is not a
 * draft a connection left behind, and its steps do not hold every connection back.
 */
export async function waitingDraftsInBooks(runner: Runner, workspaceId: string): Promise<number> {
  const { rows } = await runner.query<{ waiting: number }>(`
    -- A step that names no batch is its own draft: a standalone bill proposal is saved with kind 'add' and no
    -- submittedDraft, and counting it by its connection's sandbox made 150 proposals from one connection one draft,
    -- so two connections' 300 passed the 200-draft pause (codex review). A batch id still groups its steps into one.
    select count(distinct coalesce(st.preview->>'submittedDraft', 'step:' || st.id::text))::int as waiting
    from sandbox."sandboxSteps" st
    join sandbox.sandboxes s on s.id = st.sandbox_id
    where s.workspace_id = $1 and s.status = 'open' and s.expires_at > statement_timestamp()
      and ${APP_OF_DRAFT} is not null
      and st.state in ('pending', 'needs-recheck', 'failed')`, [workspaceId]);
  return Number(rows[0]?.waiting ?? 0);
}

export async function listOpenSandboxes(runner: Runner, workspaceId: string, personId: string): Promise<OpenSandboxSummary[]> {
  const { rows } = await runner.query<{ id: string; created_at: string; expires_at: string; pending: number; app: string | null }>(`
    select s.id, ${APP_OF_DRAFT} as app, s.created_at::text as created_at, s.expires_at::text as expires_at,
      (select count(*)::int from sandbox."sandboxSteps" st where st.sandbox_id = s.id and st.state in ('pending', 'needs-recheck', 'failed')) as pending
    from sandbox.sandboxes s
    where s.workspace_id = $1 and s.person_id = $2 and s.status = 'open' and s.expires_at > statement_timestamp()
    order by s.created_at desc`, [workspaceId, personId]);
  return rows.map(row => ({ id: row.id, createdAt: row.created_at, expiresAt: row.expires_at, pendingSteps: row.pending, ...(row.app ? { app: row.app } : {}) }));
}
