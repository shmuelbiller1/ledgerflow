/**
 * AI-assisted setup: the plan Flo proposes for new books, and the checks plain code makes on it.
 *
 * An account says WHAT the money is (rent, sales, a bank). A label says which part of the business it belongs to (the
 * branch, the truck, the fund). The plan holds both, the values of every label, where each account of an old system goes, and
 * rules for bank lines. Nothing here writes: a person reviews the plan and only then is it saved.
 *
 * `setupPlanProblems` finds what a model gets wrong without noticing: a value that does not exist, a circle of parents, an old
 * account that was forgotten, a branch hidden inside an account's name. The words go back to the model, never to the screen.
 */
import { z } from './validation';

/** What an account is used for by the app itself, whatever language its name is in: invoices post to the receivable, bills to the payable. */
export const ACCOUNT_KINDS = {
  bank: { type: 'asset', fields: { category: 'Cash', subtype: 'bank' } },
  cash: { type: 'asset', fields: { category: 'Cash', subtype: 'cash' } },
  receivable: { type: 'asset', fields: { category: 'Receivables' } },
  inventory: { type: 'asset', fields: { category: 'Inventory' } },
  fixed: { type: 'asset', fields: { category: 'Fixed Assets' } },
  card: { type: 'liability', fields: { category: 'Credit Cards', subtype: 'credit_card' } },
  payable: { type: 'liability', fields: { category: 'Payables' } },
  /** tax collected, or tax to get back */
  tax: { type: null, fields: { category: 'Taxes' } },
  loan: { type: 'liability', fields: { category: 'Debt' } },
  'direct-cost': { type: 'expense', fields: { category: 'COGS' } },
  /** due from or due to a company of the same group: an asset or a liability */
  'between-companies': { type: null, fields: { role: 'intercompany' } },
} as const;
type AccountKind = keyof typeof ACCOUNT_KINDS;

const code = z.string().trim().min(1).max(60).regex(/^[^/]+$/, 'cannot contain a slash');
const words = (max: number) => z.string().trim().min(1).max(max);
const why = z.string().trim().max(400).nullish();
/** label id → value code */
const labelValues = z.record(z.string().max(60), z.string().max(60)).nullish();

export const setupPlanSchema = z.object({
  business: z.object({
    name: z.string().trim().max(120).nullish(),
    currency: z.string().regex(/^[A-Z]{3}$/).nullish(),
    fiscalYearStartMonth: z.number().int().min(1).max(12).nullish(),
    summary: z.string().trim().max(600).nullish(),
  }),
  labels: z.array(z.object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'must be a short lower-case id such as branch or cost_code'),
    name: words(80),
    role: z.enum(['informational', 'attributed', 'self-balancing']),
    /** the role asks nothing of an entry in which no line carries this label */
    onlyWhereUsed: z.boolean().nullish(),
    /** account codes whose lines should always carry this label */
    requiredOn: z.array(code).max(200).nullish(),
    why,
    values: z.array(z.object({
      code, name: words(200), parent: code.nullish(), aliases: z.array(words(200)).max(20).nullish(),
    })).max(400),
  })).max(12),
  accounts: z.array(z.object({
    code: z.string().trim().min(1).max(40), name: words(200),
    type: z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']),
    kind: z.enum(Object.keys(ACCOUNT_KINDS) as [AccountKind, ...AccountKind[]]).nullish(),
    /** only when it is held in another currency than the books */
    currency: z.string().regex(/^[A-Z]{3}$/).nullish(),
  })).max(300),
  oldAccounts: z.array(z.object({ from: words(300), account: z.string().trim().max(40), labels: labelValues })).max(1000),
  rules: z.array(z.object({ contains: words(120), account: z.string().trim().max(40), labels: labelValues })).max(200),
  owners: z.array(z.object({ company: words(200), owner: words(200), percent: z.number().min(0).max(100) })).max(100),
  whatGoesWhere: z.array(z.object({ when: words(300), account: z.string().trim().max(40), labels: labelValues, note: why })).max(40),
  questions: z.array(z.object({ ask: words(400), assumed: z.string().trim().max(400).nullish() })).max(12),
  /** Files handed in through a connected AI (a file number from files.upload) that the plan is based on. */
  files: z.array(z.object({ fileNumber: z.string().trim().min(1).max(200), what: words(300).nullish() })).max(50).nullish(),
});
export type SetupPlan = z.output<typeof setupPlanSchema>;
export type SetupLabel = SetupPlan['labels'][number];

/** One account of the system the person comes from: a line of the trial balance or chart they sent. */
export interface OldAccount { name: string; type?: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense' }

export const plainWords = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const twice = (items: readonly string[]) => [...new Set(items.filter((item, i) => items.indexOf(item) !== i))];

/** The first item that is inside itself through its parents, or null. */
function circle(items: ReadonlyArray<{ code: string; parent?: string | null }>): string | null {
  const parentOf = new Map(items.map(item => [item.code, item.parent || '']));
  for (const item of items) {
    const seen = new Set<string>();
    for (let at = item.code; at; at = parentOf.get(at) || '') {
      if (seen.has(at)) return item.code;
      seen.add(at);
    }
  }
  return null;
}

/** What is wrong with the plan, in words a model can act on. Empty when everything fits together. */
export function setupPlanProblems(plan: SetupPlan, oldAccounts: readonly OldAccount[] = []): string[] {
  const problems: string[] = [];
  const accounts = new Map(plan.accounts.map(a => [a.code, a]));
  const labels = new Map(plan.labels.map(l => [l.id, l]));
  for (const id of twice(plan.labels.map(l => l.id))) problems.push(`Label id "${id}" is used twice.`);
  for (const fileNumber of twice((plan.files ?? []).map(file => file.fileNumber))) problems.push(`The file number "${fileNumber}" is named twice.`);
  for (const name of twice(plan.labels.map(l => plainWords(l.name)))) problems.push(`Two labels are called "${name}".`);
  for (const c of twice(plan.accounts.map(a => a.code))) problems.push(`Account code ${c} is used twice.`);
  for (const name of twice(plan.accounts.map(a => plainWords(a.name)))) problems.push(`Two accounts are called "${name}". Keep one; a label tells the parts of the business apart.`);
  if (labels.has('category')) problems.push('The label id "category" belongs to the system. Choose another id.');

  for (const label of plan.labels) {
    const values = new Set(label.values.map(v => v.code));
    for (const c of twice(label.values.map(v => v.code))) problems.push(`Label "${label.id}" has the value code "${c}" twice.`);
    for (const n of twice(label.values.map(v => plainWords(v.name)))) problems.push(`Label "${label.id}" has two values called "${n}".`);
    for (const v of label.values) if (v.parent && !values.has(v.parent)) problems.push(`In label "${label.id}" the value "${v.code}" has the parent "${v.parent}", which is not one of its values.`);
    const loop = circle(label.values);
    if (loop) problems.push(`In label "${label.id}" the value "${loop}" is inside itself through its parents.`);
    for (const c of label.requiredOn ?? []) if (!accounts.has(c)) problems.push(`Label "${label.id}" is required on account ${c}, which is not in the plan.`);
  }

  const namesIn = plan.labels.map(l => new Set(l.values.map(v => plainWords(v.name))));
  plan.labels.forEach((a, i) => plan.labels.slice(i + 1).forEach((b, j) => {
    const other = namesIn[i + 1 + j], shared = [...namesIn[i]].filter(n => other.has(n));
    if (shared.length >= 2 && shared.length * 2 > Math.min(namesIn[i].size, other.size)) problems.push(`The labels "${a.id}" and "${b.id}" hold the same things (${shared.slice(0, 3).join(', ')}). Keep one of them, with the stricter role.`);
  }));
  for (const a of plan.accounts) {
    const wanted = a.kind && ACCOUNT_KINDS[a.kind].type;
    if (wanted && wanted !== a.type) problems.push(`Account ${a.code} "${a.name}" has the kind "${a.kind}", which is for type ${wanted}, but its type is ${a.type}.`);
  }
  for (const kind of ['receivable', 'payable'] as const) if (plan.accounts.length && !plan.accounts.some(a => a.kind === kind)) problems.push(`No account has the kind "${kind}". ${kind === 'receivable' ? 'Invoices' : 'Bills'} post to it: give the books one.`);
  // a part of the business inside an account's name: the reason most old charts have hundreds of accounts
  for (const a of plan.accounts.filter(x => x.type === 'revenue' || x.type === 'expense')) {
    const name = ` ${plainWords(a.name)} `;
    for (const label of plan.labels) {
      const inside = label.values.find(v => plainWords(v.name).length > 2 && name.includes(` ${plainWords(v.name)} `));
      if (inside && name.trim() !== plainWords(inside.name)) problems.push(`Account ${a.code} "${a.name}" holds "${inside.name}", a value of the label "${label.id}", in its name. Use one general account and put the value on the line.`);
    }
  }

  const place = (what: string, account: string, given: Record<string, string> | null | undefined) => {
    if (!accounts.has(account)) problems.push(`${what} goes to account ${account || '(none)'}, which is not in the plan.`);
    for (const [id, value] of Object.entries(given ?? {})) {
      const label = labels.get(id);
      if (!label) problems.push(`${what} uses the label "${id}", which is not in the plan.`);
      else if (!label.values.some(v => v.code === value)) problems.push(`${what} uses "${value}", which is not a value code of the label "${id}".`);
    }
  };
  for (const r of plan.rules) place(`The rule for "${r.contains}"`, r.account, r.labels);
  for (const g of plan.whatGoesWhere) place(`The example "${g.when}"`, g.account, g.labels);

  const mapped = new Map<string, SetupPlan['oldAccounts'][number]>();
  for (const row of plan.oldAccounts) {
    const key = plainWords(row.from);
    if (mapped.has(key)) problems.push(`The old account "${row.from}" is placed twice.`);
    mapped.set(key, row);
    place(`The old account "${row.from}"`, row.account, row.labels);
  }
  for (const old of oldAccounts) {
    const row = mapped.get(plainWords(old.name));
    if (!row) { problems.push(`The old account "${old.name}" has no place in the plan. Copy its name exactly in "from".`); continue; }
    const to = accounts.get(row.account);
    if (to && old.type && to.type !== old.type) problems.push(`The old account "${old.name}" is of type ${old.type} but goes to ${to.code} "${to.name}", which is ${to.type}.`);
  }
  const known = new Set(oldAccounts.map(o => plainWords(o.name)));
  if (oldAccounts.length) for (const row of plan.oldAccounts) if (!known.has(plainWords(row.from))) problems.push(`"${row.from}" is not an account in the person's file.`);

  const share = new Map<string, number>();
  for (const o of plan.owners) share.set(o.company, (share.get(o.company) ?? 0) + o.percent);
  for (const [company, total] of share) if (total > 100.01) problems.push(`The owners of "${company}" add up to ${total}%, more than 100%.`);
  return problems;
}

/**
 * The plan with everything that points nowhere left out, so it can be saved: a rule to a missing account, a value of a missing
 * label. `left` counts what was left out; the person is told, because it still needs a place.
 */
export function usableSetupPlan(plan: SetupPlan): { plan: SetupPlan; left: number } {
  let left = 0;
  const first = <T>(items: readonly T[], key: (item: T) => string) => { const seen = new Set<string>(); return items.filter(item => { const k = key(item); if (seen.has(k)) { left++; return false; } seen.add(k); return true; }); };
  const accounts = first(first(plan.accounts, a => a.code), a => plainWords(a.name)), codes = new Set(accounts.map(a => a.code));
  const labels = first(plan.labels.filter(l => l.id !== 'category' || (left++, false)), l => l.id).map(label => {
    const values = first(label.values, v => v.code), known = new Set(values.map(v => v.code)), loop = circle(values);
    return { ...label, requiredOn: label.requiredOn?.filter(c => codes.has(c)), values: values.map(v => (v.parent && (loop || !known.has(v.parent)) ? (left++, { ...v, parent: null }) : v)) };
  });
  const valueOf = new Map(labels.map(l => [l.id, new Set(l.values.map(v => v.code))]));
  const placed = <T extends { account: string; labels?: Record<string, string> | null }>(rows: readonly T[]) => rows.filter(r => codes.has(r.account) || (left++, false))
    .map(r => ({ ...r, labels: Object.fromEntries(Object.entries(r.labels ?? {}).filter(([id, v]) => valueOf.get(id)?.has(v) || (left++, false))) }));
  return { plan: { ...plan, accounts, labels, rules: placed(plan.rules), oldAccounts: placed(plan.oldAccounts), whatGoesWhere: placed(plan.whatGoesWhere) }, left };
}

/** Accounts whose code is a word get a number of their type, in every place the plan names them. A code with a digit is someone's own and stays. */
export function numberedAccounts(plan: SetupPlan): SetupPlan {
  const from = { asset: 1000, liability: 2000, equity: 3000, revenue: 4000, expense: 5000 };
  const taken = new Set(plan.accounts.map(a => a.code)), codeOf = new Map<string, string>();
  for (const a of plan.accounts) {
    if (/\d/.test(a.code) || codeOf.has(a.code)) continue;
    let n = from[a.type];
    while (taken.has(String(n))) n += 10;
    taken.add(String(n)); codeOf.set(a.code, String(n));
  }
  if (!codeOf.size) return plan;
  const now = (c: string) => codeOf.get(c) ?? c;
  const placed = <T extends { account: string }>(rows: readonly T[]) => rows.map(r => ({ ...r, account: now(r.account) }));
  return { ...plan, accounts: plan.accounts.map(a => ({ ...a, code: now(a.code) })), labels: plan.labels.map(l => ({ ...l, ...(l.requiredOn ? { requiredOn: l.requiredOn.map(now) } : {}) })),
    rules: placed(plan.rules), oldAccounts: placed(plan.oldAccounts), whatGoesWhere: placed(plan.whatGoesWhere) };
}

/** The first rule whose words are in the bank line; a longer text wins, as the more exact one. */
export function ruleFor(plan: Pick<SetupPlan, 'rules'>, bankLine: string) {
  const line = ` ${plainWords(bankLine)} `;
  return [...plan.rules].sort((a, b) => b.contains.length - a.contains.length).find(r => line.includes(plainWords(r.contains)));
}
