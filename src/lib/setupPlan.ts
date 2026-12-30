/**
 * AI-assisted setup: the plan an AI proposes for new books, or for a change as the business grows, and the checks plain
 * code makes on it. The same schema and checks serve the setup window, Flo in the chat and a connected outside AI.
 *
 * An account says WHAT the money is (rent, sales, a bank). A label says which part of the business it belongs to (the
 * branch, the truck, the fund). Each label says which question it answers; no answer, no label.
 *
 * `setupPlanProblems` finds what a model gets wrong without noticing: a value that does not exist, a circle of parents, an
 * old account that was forgotten, a branch hidden inside an account's name, a label with no question, a guessed tax rate.
 * The words go back to the model or the connected AI, never to the screen.
 */
import { z } from './validation';
import { BUSINESS_PRESETS } from './businessPresets';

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
const words = (max: number, min = 1) => z.string().trim().min(min).max(max);
const str = (max: number) => z.string().trim().max(max).nullish();
const arr = <T extends z.ZodType>(item: T, max: number) => z.array(item).max(max).nullish();
const why = str(400);
/** label id -> value code */
const labelValues = z.record(z.string().max(60), z.string().max(60)).nullish();
const iso2 = z.string().trim().regex(/^[A-Z]{2}$/, 'Use a two-letter ISO country code such as IL or US');
const isoDay = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date as YYYY-MM-DD');
const currencyCode = z.string().trim().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code');
const pct = z.number().min(0).max(100);
const cents = z.number().int().nullish();
const days = arr(z.number().int().min(1).max(365), 100);
const moneyText = words(300);

const setupAddress = z.object({
  line1: str(200), line2: str(200), city: str(100), region: str(100), postalCode: str(40), country: str(100),
}).nullish();
const setupPaper = z.object({
  supplierNumber: words(120).nullish(), customerNumber: words(120).nullish(), meterNumber: words(120).nullish(),
  deliveryAddress: words(300).nullish(), bankAccount: words(120).nullish(), card: words(80).nullish(),
}).nullish();
const setupOwnerShare = z.object({ name: words(200), percent: pct });
const setupTaxId = z.object({ country: iso2, kind: z.enum(['vat', 'company', 'tax', 'other']), value: words(64) });
const setupValue = z.object({
  code, name: words(200), parent: code.nullish(), aliases: arr(words(200), 20),
  /** currency new documents for this value start in (DimensionNode.defaultCurrency) */
  currency: currencyCode.nullish(), legalName: words(200).nullish(), address: setupAddress, taxIds: arr(setupTaxId, 10),
  personInCharge: words(200).nullish(), startDate: isoDay.nullish(), endDate: isoDay.nullish(),
  /** the entity this value belongs to, e.g. { label: 'world', value: 'FERN' } */
  belongsTo: z.object({ label: code, value: code }).nullish(), customer: words(200).nullish(),
  owners: arr(setupOwnerShare, 50), paper: setupPaper,
});
const setupLabel = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'must be a short lower-case id such as branch or cost_code'),
  name: words(80), role: z.enum(['informational', 'attributed', 'self-balancing']),
  /** the role asks nothing of an entry in which no line carries this label */
  onlyWhereUsed: z.boolean().nullish(),
  /** account codes whose lines should always carry this label */
  requiredOn: arr(code, 200),
  /** the question this label answers: "Which branch earns money?" */
  why, values: z.array(setupValue).max(400),
});
const setupAccount = z.object({
  code: z.string().trim().min(1).max(40), name: words(200),
  type: z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']),
  kind: z.enum(Object.keys(ACCOUNT_KINDS) as [AccountKind, ...AccountKind[]]).nullish(),
  /** only when it is held in another currency than the books */
  currency: currencyCode.nullish(),
});
const setupBusiness = z.object({
  name: str(120), legalName: str(200), currency: currencyCode.nullish(), country: iso2.nullish(), timezone: str(80),
  businessType: str(40), businessTypes: arr(words(40), 30), accountingBasis: z.enum(['cash', 'accrual']).nullish(),
  paymentTermDays: days, fiscalYearStartMonth: z.number().int().min(1).max(12).nullish(),
  invoiceSettings: z.object({ paymentTermDays: days, invoicePrefix: str(20), defaultNotes: str(500) }).nullish(),
  address: setupAddress, summary: str(600),
});
const setupSharedCost = z.object({
  match: words(80), how: z.enum(['equal', 'fixed', 'not_answered']).nullish(),
  shares: arr(z.object({ percent: pct, account: z.string().trim().max(40).nullish(), labels: labelValues }), 50),
});
const setupRepeatingCost = z.object({
  name: words(200), account: z.string().trim().max(40), amountCents: cents,
  frequency: z.enum(['weekly', 'monthly', 'quarterly', 'yearly']).nullish(), labels: labelValues,
});
const setupTax = z.object({
  country: iso2, kind: z.enum(['vat', 'sales_tax', 'employer', 'income_tax', 'withholding', 'company', 'tax', 'other']),
  number: words(64).nullish(), ratePercent: pct.nullish(),
  /** where the registration or rate was found (a paper, a file, the person's words); never guessed */
  foundIn: str(300),
});
const setupRepair = z.object({
  label: code, action: z.enum(['merge', 'move', 'close']), from: code, into: code.nullish(), parent: code.nullish(), reason: why,
});
export const setupSampleLinesSchema = z.array(moneyText).max(50).optional();
export const setupOldAccountsSchema = z.array(z.object({
  name: words(300), type: z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']).optional(), amountCents: z.number().int().optional(),
}).strict()).max(1000).optional();

export const setupPlanSchema = z.object({
  business: setupBusiness,
  labels: z.array(setupLabel).max(12),
  accounts: z.array(setupAccount).max(300),
  oldAccounts: z.array(z.object({ from: moneyText, account: z.string().trim().max(40), labels: labelValues })).max(1000),
  oldBalances: arr(z.object({ from: moneyText, amountCents: z.number().int() }), 1000),
  rules: z.array(z.object({ contains: words(120), account: z.string().trim().max(40), labels: labelValues })).max(200),
  owners: z.array(z.object({ company: words(200), owner: words(200), percent: z.number().min(0).max(100) })).max(100),
  whatGoesWhere: z.array(z.object({ when: words(300), account: z.string().trim().max(40), labels: labelValues, note: why })).max(40),
  openingBalances: z.object({ date: isoDay, lines: z.array(z.object({ account: z.string().trim().max(40), amountCents: z.number().int() })).max(300) }).nullish(),
  sharedCosts: arr(setupSharedCost, 50),
  repeatingCosts: arr(setupRepeatingCost, 100),
  modules: arr(words(60), 50),
  taxSettings: arr(setupTax, 50),
  labelRepairs: arr(setupRepair, 100),
  questions: z.array(z.object({ ask: words(400), assumed: z.string().trim().max(400).nullish() })).max(12),
  stillToSetUp: arr(moneyText, 100),
  /** Files handed in through a connected AI (a file number from files.upload) that the plan is based on. */
  files: z.array(z.object({ fileNumber: z.string().trim().min(1).max(200), what: words(300).nullish() })).max(50).nullish(),
});
export type SetupPlan = z.output<typeof setupPlanSchema>;
export type SetupLabel = SetupPlan['labels'][number];
export type SetupValue = SetupLabel['values'][number];

/** One account of the system the person comes from: a line of the trial balance or chart they sent. */
export interface OldAccount { name: string; type?: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense'; amountCents?: number }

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
  const knownKinds = new Set(BUSINESS_PRESETS.map(preset => preset.id));
  const namedKinds = [...(plan.business.businessType ? [plan.business.businessType] : []), ...(plan.business.businessTypes ?? [])];
  for (const kind of new Set(namedKinds)) if (!knownKinds.has(kind)) problems.push(`Kind of business "${kind}" is not one of the kinds this program knows. Use one of: ${[...knownKinds].join(', ')}.`);

  for (const label of plan.labels) {
    if (!label.why?.trim()) problems.push(`Label "${label.id}" does not say which question it answers ("why"). No answer, no label: remove it, or write the question it answers.`);
    const values = new Set(label.values.map(v => v.code));
    for (const c of twice(label.values.map(v => v.code))) problems.push(`Label "${label.id}" has the value code "${c}" twice.`);
    for (const n of twice(label.values.map(v => plainWords(v.name)))) problems.push(`Label "${label.id}" has two values called "${n}".`);
    for (const v of label.values) {
      if (v.parent && !values.has(v.parent)) problems.push(`In label "${label.id}" the value "${v.code}" has the parent "${v.parent}", which is not one of its values.`);
      if (v.startDate && v.endDate && v.startDate > v.endDate) problems.push(`In label "${label.id}" the value "${v.code}" ends before it starts.`);
      if (v.belongsTo) {
        const target = labels.get(v.belongsTo.label);
        if (!target) problems.push(`In label "${label.id}" the value "${v.code}" belongs to label "${v.belongsTo.label}", which is not in the plan.`);
        else if (!target.values.some(x => x.code === v.belongsTo!.value)) problems.push(`In label "${label.id}" the value "${v.code}" belongs to "${v.belongsTo.label}:${v.belongsTo.value}", which is not a value in the plan.`);
      }
      const shares = new Map<string, number>();
      for (const o of v.owners ?? []) shares.set(o.name, (shares.get(o.name) ?? 0) + o.percent);
      for (const [name, total] of shares) if (total > 100.01) problems.push(`In label "${label.id}" the owners of "${v.code}" called "${name}" add up to ${total}%, more than 100%.`);
    }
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
  for (const row of plan.oldBalances ?? []) {
    if (oldAccounts.length && !known.has(plainWords(row.from))) problems.push(`The old balance "${row.from}" is not an account in the person's file.`);
    if (!mapped.has(plainWords(row.from)) && plan.oldAccounts.length) problems.push(`The old balance "${row.from}" has no place in "oldAccounts".`);
  }

  const opening = plan.openingBalances;
  if (opening) {
    for (const line of opening.lines) if (!accounts.has(line.account)) problems.push(`An opening balance goes to account ${line.account}, which is not in the plan.`);
    for (const c of twice(opening.lines.map(l => l.account))) problems.push(`Account ${c} has two opening balances. Put one amount for each account.`);
    const openingByAccount = new Map<string, number>();
    for (const line of opening.lines) openingByAccount.set(line.account, (openingByAccount.get(line.account) ?? 0) + line.amountCents);
    const oldByAccount = new Map<string, { amountCents: number; from: string[] }>();
    for (const row of plan.oldBalances ?? []) {
      const target = mapped.get(plainWords(row.from));
      if (!target || !accounts.has(target.account)) continue;
      const current = oldByAccount.get(target.account) ?? { amountCents: 0, from: [] };
      current.amountCents += row.amountCents;
      if (!current.from.includes(row.from)) current.from.push(row.from);
      oldByAccount.set(target.account, current);
    }
    for (const [code, old] of oldByAccount) {
      const proposed = openingByAccount.get(code) ?? 0;
      if (proposed === old.amountCents) continue;
      const account = accounts.get(code)!;
      const source = old.from.length === 1 ? `for "${old.from[0]}"` : `for ${old.from.map(name => `"${name}"`).join(', ')}`;
      problems.push(`The opening balance for account ${code} "${account.name}" is ${proposed} minor units, but the old trial balance ${source} is ${old.amountCents} minor units. Make them match before saving.`);
    }
    const openingAccounts = new Set(opening.lines.map(l => l.account));
    const balancedOld = new Set((plan.oldBalances ?? []).map(r => plainWords(r.from)));
    const labelSets = new Map<string, Map<string, string[]>>();
    for (const row of plan.oldAccounts) {
      if (!openingAccounts.has(row.account)) continue;
      if (plan.oldBalances?.length && !balancedOld.has(plainWords(row.from))) continue;
      const key = JSON.stringify(Object.entries(row.labels ?? {}).sort(([a], [b]) => a.localeCompare(b)));
      const sets = labelSets.get(row.account) ?? new Map<string, string[]>();
      sets.set(key, [...(sets.get(key) ?? []), row.from]);
      labelSets.set(row.account, sets);
    }
    for (const [code, sets] of labelSets) {
      if (sets.size < 2) continue;
      const account = accounts.get(code);
      const names = [...sets.values()].flat().map(name => `"${name}"`).join(', ');
      problems.push(`The opening balances are refused for account ${code}${account ? ` "${account.name}"` : ''}: old accounts ${names} go into it with different labels, and an opening balance line cannot keep their label split. Put each label set on its own account or remove these opening balances.`);
    }
  }
  for (const cost of plan.sharedCosts ?? []) {
    if (cost.how === 'not_answered' || cost.how == null) continue;
    let sum = 0;
    for (const s of cost.shares ?? []) {
      sum += s.percent;
      if (s.account) place(`A share of shared cost "${cost.match}"`, s.account, s.labels);
    }
    if (Math.abs(sum - 100) > 0.01) problems.push(`The shared cost "${cost.match}" splits into ${sum}%, not 100%. Ask how the business shares it; never invent a key.`);
  }
  for (const cost of plan.repeatingCosts ?? []) place(`The repeating cost "${cost.name}"`, cost.account, cost.labels);
  for (const tax of plan.taxSettings ?? []) {
    if (tax.ratePercent != null && !tax.foundIn?.trim()) problems.push(`The tax rate of ${tax.country} ${tax.kind} has no "foundIn": a tax rate is never guessed. Leave it out or say where it was found.`);
    if (tax.ratePercent == null && !tax.number && !tax.foundIn) problems.push(`The tax setting of ${tax.country} ${tax.kind} has no number or rate.`);
  }
  const sourceLabels = new Map(plan.labels.map(l => [l.id, new Set(l.values.map(v => v.code))]));
  for (const r of plan.labelRepairs ?? []) {
    const values = sourceLabels.get(r.label);
    if (!values) { problems.push(`A label repair names label "${r.label}", which is not in the plan.`); continue; }
    if (!values.has(r.from)) problems.push(`The repair of label "${r.label}" starts from "${r.from}", which is not a value in the plan.`);
    if (r.action === 'merge' && (!r.into || !values.has(r.into))) problems.push(`The repair of label "${r.label}" merges "${r.from}" into "${r.into ?? '(none)'}", which is not a value in the plan.`);
    if (r.action === 'merge' && r.into === r.from) problems.push(`The repair of label "${r.label}" merges "${r.from}" into itself.`);
    if (r.action === 'move' && (!r.parent || !values.has(r.parent))) problems.push(`The repair of label "${r.label}" moves "${r.from}" under "${r.parent ?? '(none)'}", which is not a value in the plan.`);
  }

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
  const openingBalances = plan.openingBalances ? {
    ...plan.openingBalances,
    lines: plan.openingBalances.lines.filter(l => codes.has(l.account) || (left++, false)),
  } : plan.openingBalances;
  return {
    plan: {
      ...plan, accounts, labels, rules: placed(plan.rules), oldAccounts: placed(plan.oldAccounts),
      whatGoesWhere: placed(plan.whatGoesWhere), openingBalances,
      repeatingCosts: plan.repeatingCosts?.filter(c => codes.has(c.account) || (left++, false)),
      sharedCosts: plan.sharedCosts?.map(c => ({ ...c, shares: c.shares?.map(s => ({ ...s, account: s.account && codes.has(s.account) ? s.account : null })) })),
    },
    left,
  };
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
  return {
    ...plan, accounts: plan.accounts.map(a => ({ ...a, code: now(a.code) })),
    labels: plan.labels.map(l => ({ ...l, ...(l.requiredOn ? { requiredOn: l.requiredOn.map(now) } : {}) })),
    rules: placed(plan.rules), oldAccounts: placed(plan.oldAccounts), whatGoesWhere: placed(plan.whatGoesWhere),
    openingBalances: plan.openingBalances ? { ...plan.openingBalances, lines: plan.openingBalances.lines.map(l => ({ ...l, account: now(l.account) })) } : plan.openingBalances,
    repeatingCosts: plan.repeatingCosts?.map(c => ({ ...c, account: now(c.account) })),
    sharedCosts: plan.sharedCosts?.map(c => ({ ...c, shares: c.shares?.map(s => ({ ...s, account: s.account ? now(s.account) : s.account })) })),
  };
}

/** The first rule whose words are in the bank line; a longer text wins, as the more exact one. */
export function ruleFor(plan: Pick<SetupPlan, 'rules'>, bankLine: string) {
  const line = ` ${plainWords(bankLine)} `;
  return [...plan.rules].sort((a, b) => b.contains.length - a.contains.length).find(r => line.includes(plainWords(r.contains)));
}

/** Five usual lines shown when the person brought no lines to try. */
export const USUAL_SETUP_LINES = [
  'Electricity bill, north branch',
  'Monthly bank fee',
  'Customer payment received',
  'Office rent transfer',
  'Fuel card settlement',
];

/** Where a line would go under this plan: first a rule, then an example in the person's words; nothing is saved. */
export function setupPlanTry(plan: SetupPlan, sampleLines: readonly string[] = []) {
  const usable = usableSetupPlan(plan).plan;
  const accountOf = new Map(usable.accounts.map(a => [a.code, a]));
  const lines = (sampleLines.length ? sampleLines : USUAL_SETUP_LINES).slice(0, 50).map(text => {
    const rule = ruleFor(usable, text);
    const example = !rule ? usable.whatGoesWhere.find(g => {
      const words = plainWords(g.when).split(' ').filter(w => w.length > 2);
      const line = ` ${plainWords(text)} `;
      return words.length > 0 && words.some(w => line.includes(` ${w} `));
    }) : undefined;
    const hit = rule ?? example;
    const account = hit ? accountOf.get(hit.account) : undefined;
    return {
      line: text,
      account: account ? { code: account.code, name: account.name, type: account.type } : null,
      labels: Object.entries(hit?.labels ?? {}).flatMap(([labelId, valueCode]) => {
        const label = usable.labels.find(l => l.id === labelId);
        const value = label?.values.find(v => v.code === valueCode);
        return label && value ? [{ label: label.id, labelName: label.name, value: value.code, valueName: value.name }] : [];
      }),
    };
  });
  return lines;
}

/** One small report cut by the plan's labels, from the old trial balance and where each old account goes. Nothing is saved. */
export function setupReportByLabel(plan: SetupPlan) {
  const usable = usableSetupPlan(plan).plan;
  const accountOf = new Map(usable.accounts.map(a => [a.code, a]));
  const rowOf = new Map(usable.oldAccounts.map(r => [plainWords(r.from), r]));
  const totals = new Map<string, { label: string; labelName: string; value: string; valueName: string; incomeCents: number; expenseCents: number }>();
  let incomeCents = 0, expenseCents = 0;
  for (const balance of usable.oldBalances ?? []) {
    const row = rowOf.get(plainWords(balance.from));
    const account = row ? accountOf.get(row.account) : undefined;
    if (!row || !account || (account.type !== 'revenue' && account.type !== 'expense')) continue;
    if (account.type === 'revenue') incomeCents += balance.amountCents; else expenseCents += balance.amountCents;
    for (const [labelId, valueCode] of Object.entries(row.labels ?? {})) {
      const label = usable.labels.find(l => l.id === labelId);
      const value = label?.values.find(v => v.code === valueCode);
      if (!label || !value) continue;
      const key = `${labelId}/${valueCode}`;
      const found = totals.get(key) ?? { label: label.id, labelName: label.name, value: value.code, valueName: value.name, incomeCents: 0, expenseCents: 0 };
      if (account.type === 'revenue') found.incomeCents += balance.amountCents; else found.expenseCents += balance.amountCents;
      totals.set(key, found);
    }
  }
  return {
    totals: { incomeCents, expenseCents, netCents: incomeCents - expenseCents },
    byLabel: [...totals.values()].map(v => ({ ...v, netCents: v.incomeCents - v.expenseCents })).sort((a, b) => a.label.localeCompare(b.label) || a.value.localeCompare(b.value)),
  };
}
