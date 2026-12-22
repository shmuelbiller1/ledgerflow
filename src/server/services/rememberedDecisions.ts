import { id200, nonempty, z } from '../../lib/validation';
import { transactionRunner } from '../db/pg/commandStage';
import type { CommandDefinition } from '../commands/types';
import type { Runner } from '../db/pg/sql';

export const OFFER_RATE = 0.95;
export const OFFER_MIN_CASES = 5;

const SUBJECT_KEYS = ['vendorId', 'customerId', 'contactId', 'payee', 'payeeName', 'vendorName', 'customerName', 'counterparty'] as const;
const DECISION_KEYS = ['accountId', 'cashAccountId', 'bankAccountId', 'expenseAccountId', 'incomeAccountId', 'categoryAccountId', 'taxCode', 'taxCodeId', 'taxRateId', 'classId'] as const;
const MAX_VALUE = 200;
const DOCUMENT_FIELDS = new Set(['cashAccountId', 'bankAccountId']);

export interface Decision { subject: string; field: string; value: string }
export interface Observation { command: string; subject: string; field: string; value: string | null }
export interface RememberedRow { command: string; subject: string; field: string; cases: number; choices: Record<string, number> }
export interface Suggestion { command: string; subject: string; field: string; value: string; cases: number; rate: number; label: 'from your earlier choice' }

const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number') && String(v).trim() ? String(v).trim().slice(0, MAX_VALUE) : undefined;
const normalise = (key: string, v: string) => key.endsWith('Id') ? v : v.toLowerCase().replace(/\s+/g, ' ');

function subjectOf(obj: Record<string, unknown>, fallback?: string): string | undefined {
  for (const key of SUBJECT_KEYS) {
    const v = text(obj[key]);
    if (v) return `${key}:${normalise(key, v)}`;
  }
  return fallback;
}

const LINE_KEYS = ['lines', 'splits', 'items'] as const;
function linesOf(obj: Record<string, unknown>): Record<string, unknown>[] {
  return LINE_KEYS.flatMap(k => Array.isArray(obj[k]) ? obj[k] as unknown[] : [])
    .filter((l): l is Record<string, unknown> => !!l && typeof l === 'object' && !Array.isArray(l));
}
const hasLines = (obj: Record<string, unknown>) => LINE_KEYS.some(k => Array.isArray(obj[k]));

function documentOf(input: unknown): Record<string, unknown> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const outer = input as Record<string, unknown>;
  if (subjectOf(outer) || hasLines(outer)) return outer;
  const inner = Object.values(outer).filter((v): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v) && (!!subjectOf(v as Record<string, unknown>) || hasLines(v as Record<string, unknown>)));
  return inner.length === 1 ? inner[0] : outer;
}

export function decisionsIn(input: unknown): Decision[] {
  const root = documentOf(input);
  if (!root) return [];
  const rootSubject = subjectOf(root);
  const out = new Map<string, Decision>();
  const take = (obj: Record<string, unknown>, subject: string | undefined) => {
    if (!subject) return;
    for (const field of DECISION_KEYS) {
      const value = text(obj[field]);
      if (value) out.set(`${subject}\u0000${field}\u0000${value}`, { subject, field, value });
    }
  };
  take(root, rootSubject);
  for (const line of linesOf(root)) take(line, subjectOf(line, rootSubject));
  return [...out.values()];
}

export function observe(command: string, input: unknown, outcome: 'accepted' | 'rejected'): Observation[] {
  return decisionsIn(input).map(d => ({ command, ...d, value: outcome === 'accepted' ? d.value : null }));
}

export function addObservation(row: RememberedRow | undefined, obs: Observation): RememberedRow {
  const choices = { ...(row?.choices ?? {}) };
  if (obs.value !== null) choices[obs.value] = (choices[obs.value] ?? 0) + 1;
  return { command: obs.command, subject: obs.subject, field: obs.field, cases: (row?.cases ?? 0) + 1, choices };
}

export function suggestionFrom(row: RememberedRow): Suggestion | undefined {
  if (row.cases < OFFER_MIN_CASES) return undefined;
  let best: [string, number] | undefined;
  for (const entry of Object.entries(row.choices)) if (!best || entry[1] > best[1]) best = entry;
  if (!best) return undefined;
  const rate = best[1] / row.cases;
  if (rate < OFFER_RATE) return undefined;
  return { command: row.command, subject: row.subject, field: row.field, value: best[0], cases: row.cases, rate, label: 'from your earlier choice' };
}

export function suggestFor(command: string, input: unknown, rows: readonly RememberedRow[]): Suggestion[] {
  const root = documentOf(input) ?? {};
  const rootSubject = subjectOf(root);
  const lines = linesOf(root);
  const targets: Array<[Record<string, unknown>, string | undefined]> = [[root, rootSubject], ...lines.map(l => [l, subjectOf(l, rootSubject)] as [Record<string, unknown>, string | undefined])];
  const out = new Map<string, Suggestion>();
  for (const [obj, subject] of targets) {
    if (!subject) continue;
    for (const r of rows) {
      if (r.command !== command || r.subject !== subject || text(obj[r.field]) || text(root[r.field])) continue;
      if (obj === root && lines.length && !DOCUMENT_FIELDS.has(r.field)) continue;
      const offered = suggestionFrom(r);
      if (offered) out.set(`${r.subject}\u0000${r.field}`, offered);
    }
  }
  return [...out.values()];
}


export async function recordOutcome(runner: Runner, workspaceId: string, steps: ReadonlyArray<{ command: string; input: unknown }>, outcome: 'accepted' | 'rejected'): Promise<void> {
  for (const step of steps) {
    for (const obs of observe(step.command, step.input, outcome)) {
      const { rows } = await runner.query<{ cases: number; choices: Record<string, number> }>(`select cases, choices from assistant."rememberedDecisions"
        where workspace_id = $1 and command_name = $2 and subject = $3 and field = $4 for update`, [workspaceId, obs.command, obs.subject, obs.field]);
      const next = addObservation(rows[0] ? { ...obs, cases: rows[0].cases, choices: rows[0].choices } : undefined, obs);
      await runner.query(`insert into assistant."rememberedDecisions" (workspace_id, command_name, subject, field, cases, choices)
        values ($1,$2,$3,$4,$5,$6) on conflict (workspace_id, command_name, subject, field)
        do update set cases = excluded.cases, choices = excluded.choices, updated_at = now()`,
      [workspaceId, obs.command, obs.subject, obs.field, next.cases, JSON.stringify(next.choices)]);
    }
  }
}

export async function listRemembered(runner: Runner, workspaceId: string): Promise<RememberedRow[]> {
  const { rows } = await runner.query<{ command: string; subject: string; field: string; cases: number; choices: Record<string, number> }>(
    `select command_name as command, subject, field, cases, choices from assistant."rememberedDecisions"
     where workspace_id = $1 order by command_name, subject, field`, [workspaceId]);
  return rows;
}

export async function forgetRemembered(runner: Runner, workspaceId: string, key?: { command: string; subject: string; field: string }): Promise<number> {
  const res = key
    ? await runner.query(`delete from assistant."rememberedDecisions" where workspace_id = $1 and command_name = $2 and subject = $3 and field = $4`,
      [workspaceId, key.command, key.subject, key.field])
    : await runner.query(`delete from assistant."rememberedDecisions" where workspace_id = $1`, [workspaceId]);
  return res.rowCount ?? 0;
}


export const forgetRememberedInput = z.object({
  command: id200.optional(),
  subject: nonempty.max(260).optional(),
  field: nonempty.max(60).optional(),
}).strict().refine(v => (v.command && v.subject && v.field) || (!v.command && !v.subject && !v.field), 'Give command, subject and field together, or none to forget everything');

export const forgetRememberedCommand: CommandDefinition<typeof forgetRememberedInput, { forgotten: number }> = {
  name: 'assistant.forgetremembered', apiKeyScope: 'write:workspaces',
  peopleOnly: true,
  input: forgetRememberedInput,
  roles: ['owner', 'accountant', 'bookkeeper'],
  async handler(ctx, tx, input) {
    const runner = (tx as unknown as { [transactionRunner]?: () => Runner })[transactionRunner]?.();
    if (!runner) throw new Error('Remembered choices are not available here');
    const key = input.command && input.subject && input.field ? { command: input.command, subject: input.subject, field: input.field } : undefined;
    return { forgotten: await forgetRemembered(runner, ctx.workspaceId, key) };
  },
  async preview(_ctx, input) {
    return { title: 'Forget remembered choices', lines: [input.command ? `Forget ${input.field} for ${input.subject} (${input.command})` : 'Forget every remembered choice for these books'] };
  },
  audit(_input, _result) {
    return { action: 'assistant.remembered_forgotten', entityType: 'workspace', entityId: 'remembered-decisions', description: 'Remembered assistant choices were forgotten' };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Forget a choice the assistant remembered for these books (one payee and field), or all of them; do not use it to change a posted record.',
    example: { command: 'bill.create', subject: 'payee:ocean supplies', field: 'accountId' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'Only some of command, subject and field were given.', next: 'Give all three to forget one choice, or none to forget everything.' },
      { code: 'ROLE_REQUIRED', when: 'The caller cannot change these books.', next: 'Ask an owner, accountant or bookkeeper.' },
    ],
  },
};
