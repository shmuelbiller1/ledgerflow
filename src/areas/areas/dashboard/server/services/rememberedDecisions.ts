/**
 * SBX-2 Part 3: remembered decisions. When a person accepts a proposed step the same way again and
 * again (same payee → same account, same tax code), the workspace remembers it and the assistant can
 * propose that choice first, marked "from your earlier choice" with the number of cases behind it.
 *
 * - Only offered at or above OFFER_RATE over at least OFFER_MIN_CASES cases. A rejected step counts as a
 *   case with no choice for each of its fields, so rejections lower the rate.
 * - Never auto-accepted: a remembered choice is only a suggestion the person still reviews.
 * - Always one workspace: every read and write is keyed by workspace id, never shared.
 * - A person can list and delete what is remembered.
 *
 * Only ids and short codes are kept (an account id, a tax code) against a normalised subject (the
 * payee/vendor/customer id or name); no amounts, memos or other book text.
 */
import { id200, nonempty, z } from '../../lib/validation';
import { transactionRunner } from '../db/pg/commandStage';
import type { CommandDefinition } from '../commands/types';
import type { Runner } from '../db/pg/sql';
import type { Firestore } from '../db/firestore';
import { CommandRefusal } from '../utils/commandExecutor';

export const OFFER_RATE = 0.95;
export const OFFER_MIN_CASES = 5;

/** Who the step is about, in order of preference. */
const SUBJECT_KEYS = ['vendorId', 'customerId', 'contactId', 'payee', 'payeeName', 'vendorName', 'customerName', 'counterparty'] as const;
/** The choices a person makes for that subject. */
const DECISION_KEYS = ['accountId', 'cashAccountId', 'bankAccountId', 'expenseAccountId', 'incomeAccountId', 'categoryAccountId', 'taxCode', 'taxCodeId', 'taxRateId', 'classId'] as const;
const MAX_VALUE = 200;
/** Fields set once for the whole document, not per line. */
const DOCUMENT_FIELDS = new Set(['cashAccountId', 'bankAccountId']);

export interface Decision { subject: string; field: string; value: string }
export interface Observation { command: string; subject: string; field: string; value: string | null }
export interface RememberedRow { command: string; subject: string; field: string; cases: number; choices: Record<string, number>; /** the choice a person made a rule */ rule?: string }
export interface Suggestion { command: string; subject: string; field: string; value: string; cases: number; rate: number; label: 'from your earlier choice' | 'from your rule' }

const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number') && String(v).trim() ? String(v).trim().slice(0, MAX_VALUE) : undefined;
/** Names compare without case or extra spaces; ids are kept as they are. */
const normalise = (key: string, v: string) => key.endsWith('Id') ? v : v.toLowerCase().replace(/\s+/g, ' ');

function subjectOf(obj: Record<string, unknown>, fallback?: string): string | undefined {
  for (const key of SUBJECT_KEYS) {
    const v = text(obj[key]);
    if (v) return `${key}:${normalise(key, v)}`;
  }
  return fallback;
}

/** The document's line arrays: `lines`, a bill's `splits`, an invoice's `items`. */
const LINE_KEYS = ['lines', 'splits', 'items'] as const;
function linesOf(obj: Record<string, unknown>): Record<string, unknown>[] {
  return LINE_KEYS.flatMap(k => Array.isArray(obj[k]) ? obj[k] as unknown[] : [])
    .filter((l): l is Record<string, unknown> => !!l && typeof l === 'object' && !Array.isArray(l));
}
const hasLines = (obj: Record<string, unknown>) => LINE_KEYS.some(k => Array.isArray(obj[k]));

/**
 * Command inputs wrap the document in an envelope (`{ bill: {...}, postingDay }`, `{ invoice: {...} }`).
 * When the outer object names no subject and has no lines, use the one nested object that does.
 */
function documentOf(input: unknown): Record<string, unknown> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const outer = input as Record<string, unknown>;
  if (subjectOf(outer) || hasLines(outer)) return outer;
  const inner = Object.values(outer).filter((v): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v) && (!!subjectOf(v as Record<string, unknown>) || hasLines(v as Record<string, unknown>)));
  return inner.length === 1 ? inner[0] : outer;
}

/** The (subject, field, value) choices in one step's input: top level, then each line, which may name its own subject. */
export function decisionsIn(input: unknown): Decision[] {
  const root = documentOf(input);
  if (!root) return [];
  const rootSubject = subjectOf(root);
  const out = new Map<string, Decision>();
  const take = (obj: Record<string, unknown>, subject: string | undefined) => {
    if (!subject) return;
    for (const field of DECISION_KEYS) {
      const value = text(obj[field]);
      // two lines with the same subject and field but different values are two choices, not one
      if (value) out.set(`${subject}\u0000${field}\u0000${value}`, { subject, field, value });
    }
  };
  take(root, rootSubject);
  for (const line of linesOf(root)) take(line, subjectOf(line, rootSubject));
  return [...out.values()];
}

/**
 * What a person changed on a proposed step: the choices it had before the person touched it, against the accepted input. Only
 * a clear swap counts (the same subject and field, one new value), so a split bill or another supplier teaches nothing.
 */
export function correctionsIn(before: readonly Decision[], accepted: unknown): Decision[] {
  const now = decisionsIn(accepted);
  return now.filter(d => {
    const same = (row: Decision) => row.subject === d.subject && row.field === d.field;
    return now.filter(same).length === 1 && before.some(same) && !before.some(row => same(row) && row.value === d.value);
  });
}

/** A resolved step becomes observations: accepted keeps its values, rejected records "no choice" per field. */
export function observe(command: string, input: unknown, outcome: 'accepted' | 'rejected'): Observation[] {
  return decisionsIn(input).map(d => ({ command, ...d, value: outcome === 'accepted' ? d.value : null }));
}

export function addObservation(row: RememberedRow | undefined, obs: Observation): RememberedRow {
  const choices = { ...(row?.choices ?? {}) };
  if (obs.value !== null) choices[obs.value] = (choices[obs.value] ?? 0) + 1;
  return { command: obs.command, subject: obs.subject, field: obs.field, cases: (row?.cases ?? 0) + 1, choices };
}

/** The person's rule, or else the remembered choice when it clears the rate over enough cases. */
export function suggestionFrom(row: RememberedRow): Suggestion | undefined {
  if (row.rule) {
    const cases = row.choices[row.rule] ?? 0;
    return { command: row.command, subject: row.subject, field: row.field, value: row.rule, cases, rate: row.cases ? cases / row.cases : 1, label: 'from your rule' };
  }
  if (row.cases < OFFER_MIN_CASES) return undefined;
  let best: [string, number] | undefined;
  for (const entry of Object.entries(row.choices)) if (!best || entry[1] > best[1]) best = entry;
  if (!best) return undefined;
  const rate = best[1] / row.cases;
  if (rate < OFFER_RATE) return undefined;
  return { command: row.command, subject: row.subject, field: row.field, value: best[0], cases: row.cases, rate, label: 'from your earlier choice' };
}

/**
 * Proposes remembered choices for a draft step, never changing it: the caller shows them beside the
 * step for the person to take or ignore. Fields the draft already fills are left alone.
 */
export function suggestFor(command: string, input: unknown, rows: readonly RememberedRow[]): Suggestion[] {
  // the same walk as decisionsIn: the root and each line, each with its own subject (a line falls
  // back to the root's), and a field the object being checked already fills is left alone
  const root = documentOf(input) ?? {};
  const rootSubject = subjectOf(root);
  // the root and each line decide (a line without a subject uses the root's)
  const lines = linesOf(root);
  const targets: Array<[Record<string, unknown>, string | undefined]> = [[root, rootSubject], ...lines.map(l => [l, subjectOf(l, rootSubject)] as [Record<string, unknown>, string | undefined])];
  const out = new Map<string, Suggestion>();
  for (const [obj, subject] of targets) {
    if (!subject) continue;
    for (const r of rows) {
      // filled on the line or on the document itself (a cash account is set once, on the root)
      if (r.command !== command || r.subject !== subject || text(obj[r.field]) || text(root[r.field])) continue;
      // on a draft with lines, the root offers only document-level fields (set once for the whole document)
      if (obj === root && lines.length && !DOCUMENT_FIELDS.has(r.field)) continue;
      const offered = suggestionFrom(r);
      if (offered) out.set(`${r.subject}\u0000${r.field}`, offered);
    }
  }
  return [...out.values()];
}

// ---- storage: assistant."rememberedDecisions", one row per (workspace, command, subject, field) ----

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

/**
 * A person's corrections and the rules made from them are rows of the same table, beside the choice they are about: the field
 * carries this prefix. So nothing else has to know them, and forgetting a choice forgets them with it.
 */
const CORRECTED = 'corrected:';
const RULE = 'rule:';
/** The same correction this many times makes the offer. */
export const RULE_AFTER_CORRECTIONS = 2;

/** Counts what a person corrected on an accepted step. Returns the ones made often enough to offer as a rule. */
export async function recordCorrections(runner: Runner, workspaceId: string, steps: ReadonlyArray<{ command: string; input: unknown; preview: { beforePerson?: readonly Decision[] } }>): Promise<RuleOffer[]> {
  const offers = new Map<string, RuleOffer>();
  for (const step of steps) {
    const document = documentOf(step.input);
    for (const made of correctionsIn(step.preview.beforePerson ?? [], step.input)) {
      const { rows } = await runner.query<{ times: number }>(`insert into assistant."rememberedDecisions" as r (workspace_id, command_name, subject, field, cases, choices)
        values ($1,$2,$3,$4,1,jsonb_build_object($5::text,1)) on conflict (workspace_id, command_name, subject, field)
        do update set cases = r.cases + 1, choices = r.choices || jsonb_build_object($5::text, coalesce((r.choices->>$5)::int, 0) + 1), updated_at = now()
        returning (choices->>$5)::int as times`, [workspaceId, step.command, made.subject, CORRECTED + made.field, made.value]);
      const times = rows[0]?.times ?? 0;
      if (times < RULE_AFTER_CORRECTIONS || await ruleValue(runner, workspaceId, step.command, made) === made.value) continue;
      const name = ['vendorName', 'customerName', 'payeeName', 'payee', 'counterparty'].map(key => text(document?.[key])).find(Boolean);
      offers.set(JSON.stringify([step.command, made.subject, made.field]), { command: step.command, ...made, times, subjectName: name ?? made.subject.slice(made.subject.indexOf(':') + 1), valueName: made.value });
    }
  }
  return [...offers.values()];
}

export interface RuleOffer extends Decision { command: string; times: number; subjectName: string; valueName: string }

async function ruleValue(runner: Runner, workspaceId: string, command: string, key: Pick<Decision, 'subject' | 'field'>): Promise<string | undefined> {
  const { rows } = await runner.query<{ choices: Record<string, number> }>(`select choices from assistant."rememberedDecisions"
    where workspace_id = $1 and command_name = $2 and subject = $3 and field = $4`, [workspaceId, command, key.subject, RULE + key.field]);
  return Object.keys(rows[0]?.choices ?? {})[0];
}

export async function listRemembered(runner: Runner, workspaceId: string, only?: { command: string; subjects: readonly string[] }): Promise<RememberedRow[]> {
  const { rows } = await runner.query<{ command: string; subject: string; field: string; cases: number; choices: Record<string, number> }>(
    `select command_name as command, subject, field, cases, choices from assistant."rememberedDecisions"
     where workspace_id = $1${only ? ' and command_name = $2 and subject = any($3::text[])' : ''} order by command_name, subject, field`,
    only ? [workspaceId, only.command, [...only.subjects]] : [workspaceId]);
  const keyOf = (row: { command: string; subject: string }, field: string) => JSON.stringify([row.command, row.subject, field]);
  const rules = new Map(rows.filter(row => row.field.startsWith(RULE)).map(row => [keyOf(row, row.field.slice(RULE.length)), Object.keys(row.choices)[0]]));
  return rows.filter(row => !row.field.startsWith(RULE) && !row.field.startsWith(CORRECTED)).map(row => {
    const rule = rules.get(keyOf(row, row.field));
    return rule ? { ...row, rule } : row;
  });
}

export interface LearnedDifference extends Suggestion { valueName: string }

/**
 * What a drafted step does differently from what these books learned: the draft names another account than the person's rule or
 * their usual choice. Only ever a hint for whoever drafts; nothing is changed or refused. An account no longer in use is left out.
 */
export async function learnedDifferences(db: Firestore, workspaceId: string, command: string, input: unknown): Promise<LearnedDifference[]> {
  const chosen = decisionsIn(input);
  if (!chosen.length) return [];
  const rows = await listRemembered(db.pool, workspaceId, { command, subjects: [...new Set(chosen.map(d => d.subject))] });
  const out: LearnedDifference[] = [];
  for (const row of rows) {
    const learned = suggestionFrom(row);
    const used = chosen.filter(d => d.subject === row.subject && d.field === row.field);
    if (!learned || !used.length || used.some(d => d.value === learned.value)) continue;
    if (!/accountId$/i.test(row.field)) { out.push({ ...learned, valueName: learned.value }); continue; }
    const account = (await db.collection('chartAccounts').doc(learned.value).get()).data();
    if (!account || account.workspaceId !== workspaceId || account.isArchived === true || account.archived === true) continue;
    out.push({ ...learned, valueName: typeof account.name === 'string' && account.name ? account.name : learned.value });
  }
  return out;
}

/** Forgets one remembered decision, or all of them for the workspace when no key is given. */
export async function forgetRemembered(runner: Runner, workspaceId: string, key?: { command: string; subject: string; field: string }): Promise<number> {
  const res = key
    ? await runner.query(`delete from assistant."rememberedDecisions" where workspace_id = $1 and command_name = $2 and subject = $3 and field = any($4::text[])`,
      [workspaceId, key.command, key.subject, [key.field, CORRECTED + key.field, RULE + key.field]])
    : await runner.query(`delete from assistant."rememberedDecisions" where workspace_id = $1`, [workspaceId]);
  return res.rowCount ?? 0;
}

// ---- the person's "forget" is a registered command (POST /api/v1/commands/assistant.forgetremembered) ----

export const forgetRememberedInput = z.object({
  command: id200.optional(),
  subject: nonempty.max(260).optional(),
  field: nonempty.max(60).optional(),
}).strict().refine(v => (v.command && v.subject && v.field) || (!v.command && !v.subject && !v.field), 'Give command, subject and field together, or none to forget everything');

export const forgetRememberedCommand: CommandDefinition<typeof forgetRememberedInput, { forgotten: number }> = {
  name: 'assistant.forgetremembered', apiKeyScope: 'write:workspaces',
  // a person decides what the assistant remembers about their books; never an API key or the assistant
  peopleOnly: true,
  input: forgetRememberedInput,
  roles: ['owner', 'accountant', 'bookkeeper'],
  async handler(ctx, tx, input) {
    // the delete runs on the command's own connection, so it commits or rolls back with the audit line and
    // the idempotency record; a serializable retry starts a fresh transaction and deletes (and counts) again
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

// ---- "make it a rule": a person's one press after the same correction twice (docs/PLAN.md §22) ----

export const makeRuleInput = z.object({
  command: id200, subject: nonempty.max(260), field: z.enum(DECISION_KEYS), value: nonempty.max(MAX_VALUE),
}).strict();

export const makeRuleCommand: CommandDefinition<typeof makeRuleInput, { value: string }> = {
  name: 'assistant.makerule', apiKeyScope: 'write:workspaces',
  // a person decides what these books remember; never an API key, a connected app or the assistant
  peopleOnly: true,
  input: makeRuleInput,
  roles: ['owner', 'accountant', 'bookkeeper'],
  async handler(ctx, tx, input) {
    const runner = (tx as unknown as { [transactionRunner]?: () => Runner })[transactionRunner]?.();
    if (!runner) throw new Error('Remembered choices are not available here');
    // only a correction people really made here becomes a rule, so the screen cannot make one up
    const { rows } = await runner.query<{ times: number | null }>(`select (choices->>$5)::int as times from assistant."rememberedDecisions"
      where workspace_id = $1 and command_name = $2 and subject = $3 and field = $4 for update`, [ctx.workspaceId, input.command, input.subject, CORRECTED + input.field, input.value]);
    if ((rows[0]?.times ?? 0) < RULE_AFTER_CORRECTIONS) throw new CommandRefusal('Make the same correction twice first; then it can become a rule', 409, 'NOT_CORRECTED_TWICE');
    await runner.query(`insert into assistant."rememberedDecisions" (workspace_id, command_name, subject, field, cases, choices)
      values ($1,$2,$3,$4,1,jsonb_build_object($5::text,1)) on conflict (workspace_id, command_name, subject, field)
      do update set choices = excluded.choices, updated_at = now()`, [ctx.workspaceId, input.command, input.subject, RULE + input.field, input.value]);
    return { value: input.value };
  },
  async preview(_ctx, input) {
    return { title: 'Make it a rule', lines: [`Suggest ${input.value} as ${input.field} for ${input.subject} (${input.command})`, 'A rule only suggests; every draft still waits for a person or the limits you set'] };
  },
  audit(input) {
    return { action: 'assistant.rule_made', entityType: 'workspace', entityId: 'remembered-decisions', description: 'A repeated correction was made a rule for later drafts', details: { command: input.command, field: input.field, value: input.value } };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Make a correction people made twice the choice the assistant suggests for that supplier or customer from now on; it only suggests, and do not use it to record or change an entry.',
    example: { command: 'bill.create', subject: 'vendorId:vendor_123', field: 'accountId', value: 'account_123' },
    refusals: [
      { code: 'NOT_CORRECTED_TWICE', when: 'The same correction was not made at least twice in these books.', next: 'Correct the next draft the same way; the offer then comes by itself.' },
      { code: 'ROLE_REQUIRED', when: 'The caller cannot change these books.', next: 'Ask an owner, accountant or bookkeeper.' },
    ],
  },
};
