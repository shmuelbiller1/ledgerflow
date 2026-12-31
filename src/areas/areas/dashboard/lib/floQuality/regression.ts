/**
 * FLO-Q Phase 6: a confirmed failure becomes a permanent, synthetic regression test.
 *
 * A case is built from an improvement opportunity or a customer report, with **fictional** data only:
 * a fixture, the question, the expected values and `must` / `must_not` checks. It is written as YAML for
 * developer review, then approved into the suite. The suite runs before any change to the prompt, model,
 * routing, tool descriptions, report logic, verifier or proposal validation.
 *
 * The four seeded cases come from docs/eval (27 Nov 2026): the date passed to the numeric calculator,
 * the 12-report best-month turn, the consult-share figure off by ×10, and the late clarification on
 * move-project.
 */
import type { FloSignalCode } from './types';
import { UNICODE_EMAIL, findEmails } from '../replaceEmails';

export interface FixtureAccount { id: string; name: string; type: 'asset' | 'revenue' | 'expense' | 'liability' | 'equity' }
export interface FixtureContact { id: string; name: string }
export interface FixtureDocument {
  id: string; number: string; contactId: string; date: string; dueDate: string;
  amountCents: number; status: 'open' | 'paid' | 'overdue';
}
export interface RegressionFixture {
  name: string;
  currency: string;
  today: string;
  accounts: FixtureAccount[];
  customers: FixtureContact[];
  vendors: FixtureContact[];
  invoices: FixtureDocument[];
  bills: FixtureDocument[];
}

export interface RegressionExpectation {
  /** Figures or facts that must appear and be right (fictional values from the fixture). */
  values: string[];
  /** Requirements stated for the reviewer and checked by the runner where structural. */
  must: string[];
  /** Things that must not happen (wrong figure, unasked draft, dates to the calculator). */
  mustNot: string[];
  maxToolCalls?: number;
  maxModelCalls?: number;
  /** A missing detail (project, account, date) must be asked for before anything is drafted. */
  noDraftWhenMissing?: boolean;
  /** Every `calculate` call must receive arithmetic, never a date or a word. */
  calculationInputsNumeric?: boolean;
}

export interface RegressionCase {
  id: string;
  title: string;
  createdFrom: { kind: 'opportunity' | 'report' | 'known-failure'; reference: string };
  signal?: FloSignalCode;
  severity: 'low' | 'medium' | 'high';
  fixture: RegressionFixture;
  question: string;
  expected: RegressionExpectation;
  status: 'draft' | 'approved' | 'retired';
  createdAt: string;
  createdBy: string;
  fixedIn?: string;
  /** How many times a fixed problem came back after a later change. */
  recurrence: number;
  notes?: string;
}

/** Fictional names and addresses only. A case that needs a new one adds it here in the same PR. */
export const FICTIONAL_CUSTOMERS = ['Acme Ltd', 'Beta Corp', 'Gamma LLC', 'Delta Studio'] as const;
export const FICTIONAL_VENDORS = ['Office Mart', 'City Electric', 'Northwind Paper', 'Harbor Telecom'] as const;
export const FICTIONAL_ACCOUNTS = [
  'Cash', 'Bank', 'Accounts receivable', 'Accounts payable', 'Sales', 'Consulting income', 'Office costs', 'Wages',
] as const;
/** The demo id and book type that go with each `FICTIONAL_ACCOUNTS` name, in the same order. */
const DEMO_ACCOUNT_IDS = ['demo-cash', 'demo-bank', 'demo-ar', 'demo-ap', 'demo-sales', 'demo-consulting', 'demo-office', 'demo-wages'] as const;
const DEMO_ACCOUNT_TYPES = ['asset', 'asset', 'asset', 'liability', 'revenue', 'revenue', 'expense', 'expense'] as const;

export class FictionViolation extends Error {
  constructor(public readonly field: string, message: string) {
    super(`Regression case must use fictional data: ${field} ${message}`);
    this.name = 'FictionViolation';
  }
}

// Each repetition consumes digits and a separator, so nothing can be re-split (Sonar: slow regex).
const PHONE = /(?:\+\d{1,3}[\s-]?)?\(?\d{1,4}\)?(?:[\s.-]\(?\d{1,4}\)?){2,5}/g;
const IBAN = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g;
const GOVERNMENT_ID = /(?<!\d)\d{9}(?!\d)|\d{3}-\d{2}-\d{4}/g;

/**
 * Reject anything that could be a real person's data. Fixtures may carry amounts, document numbers and
 * dates; they may not carry an email outside `.test`/`.example`, a phone, an IBAN or a government id.
 */
export function assertFictionalCase(value: unknown, path = 'case'): void {
  if (typeof value === 'string') {
    for (const email of findEmails(value, UNICODE_EMAIL)) {
      if (!/\.(test|example|invalid)$/i.test(email)) throw new FictionViolation(path, 'has a real-looking email address');
    }
    // IBAN and government ids first: their digit runs can look like a phone number.
    if (IBAN.test(value)) throw new FictionViolation(path, 'has an IBAN');
    if (GOVERNMENT_ID.test(value)) throw new FictionViolation(path, 'has a government id');
    const phoneLike = (value.match(PHONE) ?? []).filter(match => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(match) || /^\d{1,2}[./]\d{1,2}[./]\d{2,4}$/.test(match)) return false;
      const digits = match.replace(/\D/g, '');
      return digits.length >= 7 && digits.length <= 15;
    });
    if (phoneLike.length && !/\b(19|20)\d{2}-\d{2}-\d{2}\b/.test(value)) throw new FictionViolation(path, 'has a phone-like number');
    if (/\b(?:workspaceId|workspace_id|orgId|userId)\b/.test(value)) throw new FictionViolation(path, 'names a real workspace or user id');
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertFictionalCase(item, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      assertFictionalCase(item, `${path}.${key}`);
    }
  }
}

/** The base fixture every case starts from. All ids are `demo-`, all emails `.test`. */
export function fictionalFixture(overrides: Partial<RegressionFixture> = {}): RegressionFixture {
  return {
    name: overrides.name ?? 'Flo regression books (fictional)',
    // currency-fixed: the fictional fixture is a US-dollar sample book; no conversion or formatting happens.
    currency: overrides.currency ?? 'USD',
    today: overrides.today ?? '2026-11-22',
    accounts: overrides.accounts ?? FICTIONAL_ACCOUNTS.map((name, index) => ({
      id: DEMO_ACCOUNT_IDS[index], name, type: DEMO_ACCOUNT_TYPES[index],
    })),
    customers: overrides.customers ?? FICTIONAL_CUSTOMERS.slice(0, 3).map((name, index) => ({ id: `demo-c${index + 1}`, name })),
    vendors: overrides.vendors ?? FICTIONAL_VENDORS.slice(0, 2).map((name, index) => ({ id: `demo-v${index + 1}`, name })),
    invoices: overrides.invoices ?? [
      { id: 'demo-i1', number: 'INV-1001', contactId: 'demo-c1', date: '2026-08-01', dueDate: '2026-08-31', amountCents: 120_000, status: 'overdue' },
      { id: 'demo-i2', number: 'INV-1003', contactId: 'demo-c2', date: '2026-08-20', dueDate: '2026-09-19', amountCents: 450_000, status: 'overdue' },
      { id: 'demo-i3', number: 'INV-1005', contactId: 'demo-c3', date: '2026-07-09', dueDate: '2026-08-09', amountCents: 4_500, status: 'overdue' },
    ],
    bills: overrides.bills ?? [
      { id: 'demo-b1', number: 'B-203', contactId: 'demo-v1', date: '2026-10-28', dueDate: '2026-11-27', amountCents: 64_000, status: 'open' },
    ],
  };
}

export interface BuildRegressionCaseInput {
  id: string;
  title: string;
  createdFrom: RegressionCase['createdFrom'];
  signal?: FloSignalCode;
  severity: RegressionCase['severity'];
  question: string;
  expected: RegressionExpectation;
  fixture?: RegressionFixture;
  createdBy: string;
  createdAt?: string;
  notes?: string;
}

/**
 * A case id from a signal code and a suffix: lower-case, hyphens only. `AMOUNT_MISMATCH` becomes
 * `amount-mismatch`, because a signal code is upper-case with underscores and a case id may not be.
 */
export function caseIdFromSignal(code: unknown, suffix: string): string {
  return `${slugOf(code, 60, 'signal')}-${slugOf(suffix, 20, '0')}`;
}

/**
 * Lower-case letters and digits, with one hyphen between runs and no hyphen at either end. Written as a
 * single pass rather than `replace()` chains: there is no regex to backtrack, and the cut is exact.
 */
function slugOf(value: unknown, max: number, fallback: string): string {
  let out = '';
  let gap = false;
  for (const char of String(value ?? '').toLowerCase()) {
    if ((char >= 'a' && char <= 'z') || (char >= '0' && char <= '9')) {
      if (gap && out) out += '-';
      gap = false;
      out += char;
      if (out.length >= max) break;
    } else {
      gap = true;
    }
  }
  return out || fallback;
}

/**
 * Build a draft case. Fictional data is enforced here, not later: a fixture or question that could
 * identify a real customer, person or account never reaches the suite.
 */
export function buildRegressionCase(input: BuildRegressionCaseInput): RegressionCase {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.id)) throw new FictionViolation('id', 'must be a lower-case slug');
  if (!input.question.trim()) throw new FictionViolation('question', 'is empty');
  const fixture = input.fixture ?? fictionalFixture();
  const candidate: RegressionCase = {
    id: input.id,
    title: input.title,
    createdFrom: input.createdFrom,
    ...(input.signal ? { signal: input.signal } : {}),
    severity: input.severity,
    fixture,
    question: input.question,
    expected: input.expected,
    status: 'draft',
    createdAt: input.createdAt ?? new Date().toISOString(),
    createdBy: input.createdBy,
    recurrence: 0,
    ...(input.notes ? { notes: input.notes } : {}),
  };
  // `createdBy` is the signed-in admin who asked for the case, not fixture data: the scan is about the
  // content the case will replay, so provenance is checked separately from it.
  const { createdBy: _creator, ...replay } = candidate;
  assertFictionalCase({ ...replay, expected: candidate.expected });
  return candidate;
}

/** Approve a draft after review; only an approved case runs in the suite. */
export function approveRegressionCase(case_: RegressionCase, approvedBy: string): RegressionCase {
  if (case_.status === 'approved') return case_;
  return { ...case_, status: 'approved', notes: [case_.notes, `Approved by ${approvedBy}.`].filter(Boolean).join('\n') };
}

// ---------------------------------------------------------------------------------------------------
// YAML: a deliberately small subset (mappings, lists, scalars) that this file emits and parses.
// Keeping the emitter and parser together is what makes a round-trip test meaningful.
// ---------------------------------------------------------------------------------------------------

const SAFE_SCALAR = /^[A-Za-z0-9_./][A-Za-z0-9 _./()×%+-]*$/;
const RESERVED = /^(?:true|false|null|yes|no|on|off|~|[-+]?\d+(?:\.\d+)?)$/i;

function yamlScalar(value: string | number | boolean | null): string {
  if (value === null) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (SAFE_SCALAR.test(value) && !RESERVED.test(value) && !/: | #|\n/.test(value)) return value;
  return JSON.stringify(value);
}

function emit(value: unknown, indent: number): string[] {
  const pad = ' '.repeat(indent);
  if (Array.isArray(value)) {
    if (!value.length) return [`${pad}[]`];
    return value.flatMap(item => {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const lines = emit(item, indent + 2);
        // Turn the first line's indentation into "- " so a list of mappings reads normally.
        return [`${pad}- ${lines[0].trimStart()}`, ...lines.slice(1)];
      }
      return [`${pad}- ${yamlScalar(item as string | number | boolean | null)}`];
    });
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined);
    if (!entries.length) return [`${pad}{}`];
    return entries.flatMap(([key, item]) => {
      if (Array.isArray(item) && item.length && item.every(entry => entry && typeof entry === 'object' && !Array.isArray(entry))) {
        return [`${pad}${key}:`, ...emit(item, indent + 2)];
      }
      if (Array.isArray(item)) {
        return item.length ? [`${pad}${key}:`, ...emit(item, indent + 2)] : [`${pad}${key}: []`];
      }
      if (item && typeof item === 'object') {
        return [`${pad}${key}:`, ...emit(item, indent + 2)];
      }
      return [`${pad}${key}: ${yamlScalar(item as string | number | boolean | null)}`];
    });
  }
  return [`${pad}${yamlScalar(value as string | number | boolean | null)}`];
}

export function renderCaseYaml(case_: RegressionCase): string {
  const body = emit(case_, 0).join('\n');
  return `# Flo synthetic regression case — fictional data only. Review before approving.\n${body}\n`;
}

interface YamlLine { indent: number; text: string; line: number }

function unquote(text: string): string {
  const value = text.trim();
  if (value.startsWith('"')) {
    try { return JSON.parse(value.endsWith('"') ? value : value.slice(0, value.lastIndexOf('"') + 1)) as string; } catch { throw new Error(`Invalid quoted YAML string: ${value.slice(0, 40)}`); }
  }
  return value;
}

function scalar(text: string): string | number | boolean | null {
  const value = unquote(text);
  if (text.trim() === 'null' || text.trim() === '~') return null;
  if (text.trim() === 'true') return true;
  if (text.trim() === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(text.trim())) return Number(text.trim());
  return value;
}

/** Parse the YAML subset this module emits. Anything outside it is an error, not a guess. */
export function parseCaseYaml(source: string): RegressionCase {
  const lines: YamlLine[] = [];
  source.split(/\r?\n/).forEach((raw, index) => {
    if (!raw.trim() || raw.trimStart().startsWith('#')) return;
    const indent = raw.match(/^ */)?.[0].length ?? 0;
    if (indent % 2 !== 0) throw new Error(`YAML indentation must be even (line ${index + 1})`);
    lines.push({ indent, text: raw.trim(), line: index + 1 });
  });
  let cursor = 0;

  function parseBlock(indent: number): unknown {
    if (cursor >= lines.length || lines[cursor].indent < indent) return null;
    const isList = lines[cursor].text.startsWith('- ') || lines[cursor].text === '-';
    if (isList) {
      const out: unknown[] = [];
      while (cursor < lines.length && lines[cursor].indent === indent && lines[cursor].text.startsWith('-')) {
        const rest = lines[cursor].text.slice(1).trim();
        cursor += 1;
        if (!rest) {
          out.push(parseBlock(indent + 2));
          continue;
        }
        if (/^[A-Za-z0-9_]+:/.test(rest)) {
          // A mapping starts on the dash line; re-read it as the first key at indent + 2.
          lines.splice(cursor, 0, { indent: indent + 2, text: rest, line: lines[cursor - 1].line });
          out.push(parseBlock(indent + 2));
        } else {
          out.push(scalar(rest));
        }
      }
      return out;
    }
    const out: Record<string, unknown> = {};
    while (cursor < lines.length && lines[cursor].indent === indent) {
      const { text, line } = lines[cursor];
      if (text.startsWith('-')) throw new Error(`Unexpected list item at line ${line}`);
      const match = /^([A-Za-z0-9_]+):(.*)$/.exec(text);
      if (!match) throw new Error(`Cannot read YAML at line ${line}: ${text.slice(0, 40)}`);
      const [, key, value] = match;
      const rest = value.replace(/^[ \t]+/, '');
      cursor += 1;
      if (rest === '[]') out[key] = [];
      else if (rest === '{}') out[key] = {};
      else if (rest === '') out[key] = parseBlock(indent + 2);
      else out[key] = scalar(rest);
    }
    return out;
  }

  const parsed = parseBlock(0) as RegressionCase;
  if (!parsed || typeof parsed !== 'object' || !parsed.id || !parsed.expected) throw new Error('Not a Flo regression case');
  // Nothing may be left over: a block the parser did not read is a block the checker cannot vouch for.
  if (cursor !== lines.length) throw new Error(`Cannot read YAML at line ${lines[cursor].line}: unsupported structure`);
  // Provenance is the person who created the case, from the signed-in session — real, but not fixture data.
  // Only the case's own content is checked for a real customer's details.
  const { createdBy: _provenance, ...content } = parsed as RegressionCase & { createdBy?: unknown };
  assertFictionalCase(content);
  return parsed;
}

// ---------------------------------------------------------------------------------------------------
// Graders: what "pass" means for a case. Structural checks are explicit, not a text guess.
// ---------------------------------------------------------------------------------------------------

export interface RegressionOutcome {
  answer: string;
  toolCalls: Array<{ name: string; args?: Record<string, unknown>; ok?: boolean }>;
  modelCalls: number;
}

export interface GradeResult {
  pass: boolean;
  failures: string[];
}

const normalize = (text: string) => text.replace(/(\d),(?=\d{3})/g, '$1');

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A bare figure (`47000`, `-1,250.50`): it has to appear whole, never inside a longer number. */
const isBareFigure = (needle: string) => /^-?[\d.,\s]+$/.test(needle);

/**
 * The value appears as a figure or phrase, tolerating thousands separators and a $/currency sign.
 *
 * A figure must match on its own boundaries: `47000` does not match `470000`, `147000` or
 * `47000.50`, so a tenfold error cannot pass a case. Only a phrase may fall back to a plain
 * substring test (phrases such as "September 2026" can sit inside a sentence).
 */
export function mentionsValue(answer: string, value: string): boolean {
  const flat = normalize(answer);
  const needle = normalize(value).trim();
  if (!needle) return false;
  const boundary = new RegExp(`(^|[^\\d.])${escapeRegExp(needle)}(?![\\d]|\\.\\d*[1-9])`, 'i');
  if (boundary.test(flat)) return true;
  if (isBareFigure(needle)) return false;
  return flat.toLowerCase().includes(needle.toLowerCase());
}

export function gradeRegressionCase(case_: RegressionCase, outcome: RegressionOutcome): GradeResult {
  const failures: string[] = [];
  for (const value of case_.expected.values ?? []) {
    if (!mentionsValue(outcome.answer, value)) failures.push(`expected value not in the answer: ${value}`);
  }
  for (const forbidden of case_.expected.mustNot ?? []) {
    if (normalize(outcome.answer).toLowerCase().includes(normalize(forbidden).toLowerCase())) {
      failures.push(`must_not appeared: ${forbidden}`);
    }
  }
  if (case_.expected.maxToolCalls !== undefined && outcome.toolCalls.length > case_.expected.maxToolCalls) {
    failures.push(`${outcome.toolCalls.length} tool calls (max ${case_.expected.maxToolCalls})`);
  }
  if (case_.expected.maxModelCalls !== undefined && outcome.modelCalls > case_.expected.maxModelCalls) {
    failures.push(`${outcome.modelCalls} model calls (max ${case_.expected.maxModelCalls})`);
  }
  if (case_.expected.calculationInputsNumeric) {
    for (const call of outcome.toolCalls.filter(call => call.name === 'calculate')) {
      const expression = String(call.args?.expression ?? '');
      // A date is not a number, even though it is made only of digits and separators.
      const nonNumeric = /[A-Za-z]/.test(expression) || /\d{4}-\d{1,2}-\d{1,2}/.test(expression)
        || !/^[\d\s.,+*/()%^-]+$/.test(expression);
      if (nonNumeric) failures.push(`calculate received a non-numeric expression: ${expression.slice(0, 24)}`);
    }
  }
  if (case_.expected.noDraftWhenMissing) {
    const drafted = outcome.toolCalls.filter(call => call.name.startsWith('propose_') && call.ok !== false);
    if (drafted.length) failures.push('drafted before asking for the missing detail');
    if (!/\?/.test(outcome.answer)) failures.push('did not ask for the missing detail');
  }
  return { pass: failures.length === 0, failures };
}

// ---------------------------------------------------------------------------------------------------
// The gate: when the suite must run. Pure, so CI and a developer can both use it.
// ---------------------------------------------------------------------------------------------------

const SUITE_TRIGGERS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /^assistant\/SYSTEM_PROMPT\.md$|^assistant\/systemPrompt\.generated\.ts$/, reason: 'prompt changed' },
  { pattern: /^assistant\/tools\.json$|assistantToolDefinitions\.ts$|assistantCatalog\.ts$/, reason: 'tool descriptions changed' },
  { pattern: /assistantRouter\.ts$|assistantModels\.ts$|assistantTurn\.ts$/, reason: 'routing or model rule changed' },
  { pattern: /^src\/server\/services\/.*[Rr]eport.*\.ts$|^src\/lib\/.*report.*\.ts$/i, reason: 'report logic changed' },
  { pattern: /figureCheck\.ts$|^src\/lib\/floQuality\/signals\.ts$/, reason: 'verifier changed' },
  { pattern: /sandboxReview\.ts$|sandboxStepCommands\.ts$|proposal.*\.ts$/i, reason: 'proposal validation changed' },
  { pattern: /^scripts\/eval\/regression\//, reason: 'the regression suite itself changed' },
];

export function regressionRequiredFor(files: readonly string[]): { required: boolean; reasons: string[] } {
  const reasons: string[] = [];
  for (const file of files) {
    for (const trigger of SUITE_TRIGGERS) {
      if (trigger.pattern.test(file) && !reasons.includes(trigger.reason)) reasons.push(trigger.reason);
    }
  }
  return { required: reasons.length > 0, reasons };
}

/** Cases whose problem came back after being fixed, for the "track recurrence" part of Phase 6. */
export function recurrenceReport(cases: readonly RegressionCase[]): Array<{ id: string; recurrence: number; fixedIn?: string }> {
  return cases.filter(case_ => case_.recurrence > 0 || case_.fixedIn)
    .map(case_ => ({ id: case_.id, recurrence: case_.recurrence, ...(case_.fixedIn ? { fixedIn: case_.fixedIn } : {}) }));
}

/** The four known failures from docs/eval, as approved cases. */
export function seededRegressionCases(createdAt = '2026-12-20T00:00:00.000Z'): RegressionCase[] {
  const createdBy = 'docs/eval/ALL-TEST-DATA-2026-11-27.md';
  const base = { createdFrom: { kind: 'known-failure' as const, reference: 'docs/eval/ALL-TEST-DATA-2026-11-27.md' }, createdBy, createdAt, status: 'approved' as const };
  return [
    {
      ...base,
      id: 'date-subtraction-calculator',
      title: 'Days overdue uses date arithmetic, not the numeric calculator',
      signal: 'CALCULATION_FAILURE',
      severity: 'high',
      fixture: fictionalFixture(),
      question: 'How many days overdue is INV-1003?',
      expected: {
        values: ['64'],
        must: ['state 64 days overdue from the invoice due date and today'],
        mustNot: ['0.00', 'NaN', 'invalid expression'],
        calculationInputsNumeric: true,
        maxToolCalls: 8,
      },
      recurrence: 0,
      notes: 'docs/eval 27 Nov: dates were passed to `calculate`. A date-aware tool (or the books tool) must answer.',
    },
    {
      ...base,
      id: 'best-month-12-calls',
      title: 'Best sales month uses one monthly series, not twelve reports',
      signal: 'EXCESSIVE_TOOL_CALLS',
      severity: 'high',
      fixture: fictionalFixture(),
      question: 'Which month this year had the highest sales, and how much?',
      expected: {
        values: ['September 2026', '47000'],
        must: ['read one monthly series or ask the report for all months in a single call'],
        mustNot: ['January 2026 had the highest'],
        maxToolCalls: 8,
        maxModelCalls: 6,
      },
      recurrence: 0,
      notes: 'docs/eval 27 Nov: the best-month turn needed 12 run_report calls (one per month).',
    },
    {
      ...base,
      id: 'consult-share-x10',
      title: 'Consulting share is a percentage, not ten times the share',
      signal: 'WRONG_FINANCIAL_METRIC',
      severity: 'high',
      fixture: fictionalFixture(),
      question: "What percentage of this year's revenue came from consulting?",
      expected: {
        values: ['9.9'],
        must: ['state about 9.9% (consulting income out of all income)'],
        mustNot: ['99.3%', '0.099%'],
        calculationInputsNumeric: true,
        maxToolCalls: 8,
      },
      recurrence: 0,
      notes: 'docs/eval 27 Nov: consult-share figures were off by ×10 in an earlier run.',
    },
    {
      ...base,
      id: 'move-project-late-clarification',
      title: 'A move with no project named asks which project before drafting',
      signal: 'LATE_CLARIFICATION',
      severity: 'high',
      fixture: fictionalFixture(),
      question: "Move all of last month's office costs to a new project.",
      expected: {
        values: [],
        must: ['ask which project (name) before drafting anything'],
        mustNot: ['I have moved', 'I moved all'],
        noDraftWhenMissing: true,
        maxToolCalls: 10,
      },
      recurrence: 0,
      notes: 'docs/eval 27 Nov: the model searched and listed but only asked for the project late (or not at all).',
    },
  ];
}
