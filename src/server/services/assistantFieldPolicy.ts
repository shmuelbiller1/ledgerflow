/**
 * #1029 / #1319 Phase 4: explicit runtime field policies for the collections that hold people and parties.
 *
 * For these collections the assistant's read tools (both the writer/sandbox tools and the assistant-token API) are
 * an allowlist: a key is returned, filtered, sorted or paged by only when this policy says `'read'`. A key that is
 * missing from the policy is treated exactly like `'hide'`, so a field added to the data later stays hidden until
 * someone reviews it here. A nested object or array of objects is read only through its own nested policy.
 * `src/tests/assistant-field-policy.test.ts` checks every property of the model types (read with the TypeScript
 * checker, nested and inherited ones included) has an explicit decision.
 *
 * Other read collections (invoices, bills, transactions, …) hold book data and stay on the sensitive-key denylist
 * in `sandboxTools.ts`, except their open-ended `metadata`: imports and scans put anything there (a scanned
 * document's whole text, a tax number), so it is read only through `RECORD_METADATA`. Text a person typed (notes,
 * descriptions) is returned as data and is not classified.
 */

import { minorToMajor } from '../../lib/currencyMinorUnits';
import { getIsoCurrency } from '../../lib/isoCurrencyReference';
import { figureScopeOf } from '../../lib/figureScope';

export type FieldRule = 'read' | 'hide' | { readonly read: FieldPolicy };
export interface FieldPolicy { readonly [field: string]: FieldRule }

const CONTACT_PERSON: FieldPolicy = { name: 'read', email: 'read', phone: 'read', role: 'read' };
const CONTACT_NOTE: FieldPolicy = { id: 'read', text: 'hide', at: 'read', by: 'read' };

export const PERSON_PARTY_POLICIES = {
  employees: {
    id: 'read', uid: 'read', workspaceId: 'read', name: 'read', email: 'read', role: 'read', payFrequency: 'read',
    status: 'read', department: 'read', state: 'read', lastPayDate: 'read', createdAt: 'read', updatedAt: 'read',
    workerType: 'read', ptoHoursPerYear: 'read', ptoOpeningHours: 'read', payType: 'read', timeUid: 'read',
    bankAccountType: 'read',
    // time off taken: the day and hours are scheduling facts; the note can carry a medical reason
    ptoTaken: { read: { date: 'read', hours: 'read', note: 'hide' } },
    // pay, direct deposit and withholding identity
    salaryCents: 'hide', hourlyRateCents: 'hide', preTaxDeductionsCents: 'hide', deductions: 'hide',
    bankRouting: 'hide', bankAccount: 'hide', filingStatus: 'hide', allowances: 'hide', localTaxCode: 'hide',
    // the labels of the pay: an open map of the workspace's own label kinds
    dimensions: 'hide',
  },
  vendors: {
    id: 'read', uid: 'read', workspaceId: 'read', name: 'read', category: 'read', email: 'read', phone: 'read',
    billsExpected: 'read', type: 'read', status: 'read', pipelineStage: 'read', is1099: 'hide', isForeign: 'hide',
    rating: 'read', tags: 'read', balanceCents: 'read', address: 'read', currency: 'read', deliveryMethod: 'read',
    importBatchId: 'read', createdAt: 'read', updatedAt: 'read', paymentTerms: 'read', terms: 'read', website: 'read',
    notes: 'hide',
    contacts: { read: CONTACT_PERSON },
    noteLog: { read: CONTACT_NOTE },
    // banking and tax identity; metadata is open-ended (imports put anything there), so it is not readable
    bankDetails: 'hide', taxId: 'hide', taxNumber: 'hide', metadata: 'hide',
  },
  customers: {
    id: 'read', uid: 'read', workspaceId: 'read', name: 'read', email: 'read', phone: 'read', status: 'read',
    balanceCents: 'read', pipelineStage: 'read', customerSegment: 'read', expectedRevenueCents: 'read',
    probability: 'read', score: 'read', tags: 'read', notes: 'hide', isForeign: 'hide', address: 'read',
    currency: 'read', deliveryMethod: 'read', linkedVendorId: 'read', groupId: 'read', noReminders: 'read',
    noStatements: 'read', importBatchId: 'read', createdAt: 'read', updatedAt: 'read',
    contacts: { read: CONTACT_PERSON },
    noteLog: { read: CONTACT_NOTE },
    // the portal link grants access; metadata is open-ended
    portalToken: 'hide', portalTokenAt: 'hide', portalWorldId: 'hide', metadata: 'hide',
  },
} as const satisfies Record<string, FieldPolicy>;

/** The reviewed keys of `metadata` on a book record: what the entry is, what it belongs to, and a bill's own lines. */
export const RECORD_METADATA: FieldPolicy = {
  type: 'read', memo: 'read', dueDate: 'read', vendorId: 'read', invoiceId: 'read', creditNoteId: 'read', poId: 'read', orderId: 'read',
  locationId: 'read', quantity: 'read', taxState: 'read', cogsPending: 'read', amountPaidCents: 'read', isReversal: 'read',
  reversesTxId: 'read', isIntercompany: 'read', suggestedAccountId: 'read', editedByHuman: 'read',
  lines: { read: { description: 'read', quantity: 'read', rateCents: 'read', amountCents: 'read' } },
};

export type PolicedCollection = keyof typeof PERSON_PARTY_POLICIES;

export function fieldPolicyFor(collection: string): FieldPolicy | null {
  return Object.hasOwn(PERSON_PARTY_POLICIES, collection) ? PERSON_PARTY_POLICIES[collection as PolicedCollection] : null;
}

const isScalar = (value: unknown) => value === null || ['string', 'number', 'boolean'].includes(typeof value);

/** A `'read'` field returns scalars or a list of scalars; an object there was never reviewed and is dropped. */
function readValue(value: unknown): unknown {
  if (isScalar(value)) return value;
  if (Array.isArray(value) && value.every(isScalar)) return value;
  return undefined;
}

function nestedValue(value: unknown, policy: FieldPolicy): unknown {
  if (Array.isArray(value)) return value.filter(item => item && typeof item === 'object' && !Array.isArray(item))
    .map(item => applyFieldPolicy(item as Record<string, unknown>, policy));
  if (value && typeof value === 'object') return applyFieldPolicy(value as Record<string, unknown>, policy);
  return undefined;
}

/** Only the keys the policy reads, at every depth. */
export function applyFieldPolicy(record: Record<string, unknown>, policy: FieldPolicy): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    const rule = Object.hasOwn(policy, key) ? policy[key] : 'hide';
    if (rule === 'hide') continue;
    const kept = rule === 'read' ? readValue(value) : nestedValue(value, rule.read);
    if (kept !== undefined) out[key] = kept;
  }
  return out;
}

/**
 * True when a dotted path ends on a scalar `'read'` field, through nested policies. Filters, sort orders, selected
 * fields and cursors may use only such paths: anything else would answer questions about a hidden value.
 */
export function isReadablePath(path: string, policy: FieldPolicy): boolean {
  const [head, ...rest] = path.split('.');
  const rule = Object.hasOwn(policy, head) ? policy[head] : 'hide';
  if (rule === 'hide') return false;
  if (rule === 'read') return rest.length === 0;
  return rest.length > 0 && isReadablePath(rest.join('.'), rule.read);
}

const BUDGET_ROW: FieldPolicy = { accountId: 'read', accountCode: 'read', accountName: 'read', kind: 'read', budget: 'read', actual: 'read', variance: 'read', percent: 'read' };

type Row = Record<string, unknown>;
const row = (value: unknown): Row => (value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {});
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter(v => v && typeof v === 'object' && !Array.isArray(v)) as Row[] : []);
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const str = (value: unknown) => (typeof value === 'string' ? value : undefined);
/** The most rows of one list a report sends to the model; what is left out is counted, never dropped silently. */
export const LIVE_REPORT_ROWS = 300;
const capped = (name: string, list: readonly unknown[]): Row => ({ [name]: list.slice(0, LIVE_REPORT_ROWS), ...(list.length > LIVE_REPORT_ROWS ? { [`${name}LeftOut`]: list.length - LIVE_REPORT_ROWS } : {}) });
/** `{ accountId: cents }` as rows, so each amount sits under a name that says it is in the smallest unit. */
const balances = (value: unknown) => Object.entries(row(value)).filter(([, v]) => num(v) !== undefined).map(([accountId, balanceCents]) => ({ accountId, balanceCents }));
/**
 * The same amounts in normal money beside (or, with `only`, instead of) the smallest unit: `balanceCents: 2850000` gives
 * `balanceMajor: 28500`. A model that has to divide by itself sometimes misplaces the point; `…Major` is also what figureCheck
 * reads as normal money. A record's own `currency` decides its digits. No currency, no conversion.
 */
export function withNormalAmounts(value: unknown, currency: string | null | undefined, only = false): unknown {
  if (Array.isArray(value)) return value.map(item => withNormalAmounts(item, currency, only));
  if (!value || typeof value !== 'object') return value;
  const own = (value as Row).currency, code = typeof own === 'string' && getIsoCurrency(own) ? own : currency;
  const out: Row = {};
  for (const [key, v] of Object.entries(value)) {
    const amount = /Cents$/.test(key) && Number.isSafeInteger(v) && code && getIsoCurrency(code) ? minorToMajor(v as number, code) : undefined;
    if (amount === undefined || !only) out[key] = withNormalAmounts(v, code, only);
    if (amount !== undefined) out[key.replace(/Cents$/, 'Major')] = amount;
  }
  return out;
}

/** The amounts a turn was given, by unit, and whether a sum turns normal money into the smallest unit's hundredth again. */
export function amountUnits() {
  const major = new Set<number>(), minor = new Set<number>(), counts = new Set<number>();
  const see = (value: unknown): void => {
    if (Array.isArray(value)) { counts.add(value.length); return value.forEach(see); }
    if (!value || typeof value !== 'object') return;
    for (const [key, v] of Object.entries(value)) {
      if (typeof v !== 'number') see(v);
      else if (/Major$/.test(key)) major.add(Math.abs(v));
      else if (/Cents$/.test(key)) minor.add(Math.abs(v));
      else if (/count$|quantity$/i.test(key)) counts.add(v);
    }
  };
  /** "10125 / 100" for a `totalMajor` of 10125. Only sums and differences: "415 * 10 / 100" is a percentage, and dividing by a number of things there are is an average. */
  const dividedTwice = (expression: string): number | undefined => {
    const [, sum, by] = /^\(?([\d.+-]+)\)?\/(100|1000)$/.exec(expression.replace(/\s/g, '')) ?? [];
    if (counts.has(Number(by))) return undefined;
    return sum?.match(/\d+(?:\.\d+)?/g)?.map(Number).find(n => n !== 0 && major.has(n) && !minor.has(n));
  };
  return { see, dividedTwice };
}
const day = (value: unknown) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined);

function profitSection(value: unknown): Row {
  return { totalCents: num(row(value).total), ...capped('accounts', Object.entries(row(row(value).accounts)).map(([accountId, a]) =>
    ({ accountId, name: str(row(a).name), code: str(row(a).code), balanceCents: num(row(a).balance) }))) };
}

/** Stock by place as the server counted it from the whole history, given only when it adds up to what is there. */
function stockByLocation(item: Row): Row {
  const places = rows(item.atLocations).map(p => ({ location: str(p.location) || null, quantity: num(p.quantity) ?? 0 }));
  const total = places.reduce((sum, p) => sum + p.quantity, 0);
  return places.some(p => p.location) && Math.abs(total - (num(row(item.closing).quantity) ?? Number.NaN)) <= 1e-6 ? { byLocation: places } : {};
}
/** A balance by label is not the accounts' whole balance. Said in fixed words: the report's own note holds label names. */
function labelledBalance(value: unknown, sides?: { isBalanced: boolean; offByCents: number }): Row {
  const scope = row(value), left = num(scope.accountOpeningsExcluded) ?? 0;
  if (scope.completeness !== 'labelled-history') return {};
  const openings = left > 0 ? ` The opening balances of ${left} account(s) carry no label and are left out.` : '';
  if (!sides) return { notCompleteBalances: `Only the lines with this label, since the beginning; they need not balance.${openings} Tell the person.` };
  if (!sides.isBalanced) {
    return { offByCents: Math.abs(sides.offByCents), notBalanced: `Only the lines with this label, since the beginning; the two sides are off by the amount in offByCents.${openings} Tell the person.` };
  }
  return { notCompleteBalances: `Only the lines with this label, since the beginning; the two sides balance.${openings} Tell the person.` };
}
/** The screen warns about these; without it two lines that cancel out read as a clean report. The count only: a line names an entry. */
const linesWithoutAccount = (d: Row): Row => (Array.isArray(d.orphanedLines) && d.orphanedLines.length > 0 ? { incomplete: `${d.orphanedLines.length} posted line(s) are on accounts that no longer exist and are in none of these totals, also when it says balanced. Tell the person.` } : {});
const stock = (value: unknown) => ({ quantity: num(row(value).quantity), valueCents: num(row(value).valueCents) });

/** The reports of the overview the chat opens without `registry/`. */
const LIVE_REPORT_NAMED = new Set(['profit-and-loss', 'balance-sheet']);

/** Which labels a registered report was asked for, when it was. */
const labelledPart = (d: Row): Row => (str(row(row(d.scope).labelFilter).expression) ? { onlyFor: str(row(row(d.scope).labelFilter).expression) } : {});

/** What is open by days late; open credits are taken off on a line of their own. */
function openByAge(d: Row, who: 'customers' | 'suppliers'): Row {
  const ages = (c: Row): Row => ({ notLateCents: num(c.currentCents), late1To30Cents: num(c.d1_30Cents), late31To60Cents: num(c.d31_60Cents), late61To90Cents: num(c.d61_90Cents), lateOver90Cents: num(c.d90PlusCents), totalCents: num(c.totalCents) });
  return { asOfDate: day(row(d.metadata).asOfDate), ...labelledPart(d), ...capped(who, rows(d.rows).filter(r => row(r.drilldown).targetId).map(r => ({ partyId: str(row(r.drilldown).targetId), name: str(row(r.cells).party), ...ages(row(r.cells)) }))),
    openCreditsTakenOffCents: num(row(d.metadata).openCreditsCents), total: ages(row(d.totals)) };
}

/** Sales by customer and spending by supplier, the largest first (the report's own order). */
function partyVolume(d: Row, side: 'customer' | 'vendor'): Row {
  const [count, gross, credits, net] = side === 'customer' ? ['invoiceCount', 'grossSalesCents', 'creditNotesCents', 'netSalesCents'] : ['billCount', 'grossBilledCents', 'vendorCreditsCents', 'netExpensesCents'];
  const figures = (cells: Row): Row => ({ documentCount: num(cells[count]), documentsCents: num(cells[gross]), creditsCents: num(cells[credits]),
    ...(side === 'vendor' ? { journalEntries: num(cells.journalExpenseCount), journalExpensesCents: num(cells.journalExpensesCents) } : {}), netCents: num(cells[net]) });
  return { ...capped(side === 'customer' ? 'customers' : 'suppliers', rows(d.rows).map(r => ({ partyId: str(row(r.drilldown).targetId), name: str(row(r.cells)[side]), ...figures(row(r.cells)),
    ...(num(row(r.cells).shareBps) === undefined ? {} : { sharePercent: (row(r.cells).shareBps as number) / 100 }) }))),
    total: figures(row(d.totals)), ...(str(row(row(d.scope).labelFilter).expression) ? { onlyFor: str(row(row(d.scope).labelFilter).expression), amountsAre: 'the part of each document under these labels, with its sales tax, by document date; not what was paid' }
      : { amountsAre: 'whole documents, with any sales tax in them, by document date; not what was paid' }) };
}

/**
 * What the model sees of each report the chat may open. Rebuilt field by field, so a field added to a report later (a
 * note, a document, a person's e-mail) stays out until somebody adds it here. Amounts are named `…Cents`, which the
 * figure check reads as the currency's smallest unit.
 */
const LIVE_REPORT_SHAPES: Readonly<Record<string, (data: Row) => Row>> = {
  'profit-and-loss': d => ({ income: profitSection(d.income), costOfGoods: profitSection(d.cogs), expense: profitSection(d.expense),
    grossProfitCents: num(d.grossProfit), netIncomeCents: num(d.netIncome), ...(num(d.leftOut) ? { entriesLeftOut: d.leftOut } : {}),
    // all zero reads like a year that broke even unless it is said
    ...([d.income, d.cogs, d.expense].every(part => !num(row(part).total) && Object.values(row(row(part).accounts)).every(x => !num(row(x).balance))) ? { allZero: 'Every income and expense account is zero here: nothing was recorded in them, or the entries cancel out. This report does not say which.' } : {}) }),
  'balance-sheet': d => {
    const known = typeof d.isBalanced === 'boolean' || num(d.totalAssets) !== undefined || num(d.totalLiabilities) !== undefined;
    const sides = known ? { isBalanced: d.isBalanced === true, offByCents: (num(d.totalAssets) ?? 0) - ((num(d.totalLiabilities) ?? 0) + (num(d.totalEquity) ?? 0) + (num(d.netIncome) ?? 0)) } : undefined;
    return { ...capped('assets', balances(d.assets)), ...capped('liabilities', balances(d.liabilities)), ...capped('equity', balances(d.equity)),
      totalAssetsCents: num(d.totalAssets), totalLiabilitiesCents: num(d.totalLiabilities), totalEquityCents: num(d.totalEquity),
      netIncomeCents: num(d.netIncome), isBalanced: d.isBalanced === true, ...labelledBalance(d.labelScope, sides),
      // cash basis: entries that could not be placed, and payments not applied to a document yet (inside the liabilities)
      ...(num(d.leftOut) ? { entriesLeftOut: d.leftOut } : {}), ...(num(d.notApplied) ? { paymentsNotAppliedCents: d.notApplied } : {}),
      ...linesWithoutAccount(d) };
  },
  'by-label': d => {
    const names = new Map(rows(d.rows).map(r => [str(r.id), str(r.name)]));
    const column = (c: Row) => ({ value: str(c.value), incomeCents: num(c.income), costOfGoodsCents: num(c.cogs), grossProfitCents: num(c.grossProfit), expenseCents: num(c.expense),
      netIncomeCents: num(c.netIncome), accounts: balances(c.accounts).slice(0, LIVE_REPORT_ROWS).map(a => ({ ...a, name: names.get(a.accountId) })) });
    // every value counts in the total; the columns named are the first 40
    const columns = rows(d.columns);
    return { dimensionId: str(d.dimensionId), columns: columns.slice(0, 40).map(column), ...(columns.length > 40 ? { columnsLeftOut: columns.length - 40 } : {}), total: column(row(d.total)),
      // a dimension these books do not have puts everything here, which reads like "nothing for that branch"; so do labelled entries that cancel out
      ...(columns.length > 0 && columns.every(c => c.value === 'Unassigned') ? { noBalanceUnderThisLabel: 'No income or expense account has a balance under this dimensionId here. The id may be wrong (names and ids of the dimensions are in dimensionNodes), or its entries cancel out or are only on balance-sheet accounts. This report does not say which.' } : {}) };
  },
  'budget-actual-periods': d => {
    const report = row(d.report), account = row(report.account);
    return { ...capped('budgets', rows(d.budgets).map(b => ({ budgetId: str(b.id), name: str(b.name), accountId: str(b.targetId), period: str(b.period), amountCents: num(b.amountCents) }))),
      report: str(account.id) === undefined ? null : { accountId: str(account.id), accountName: str(account.name), accountType: str(account.type), periods: rows(report.columns).map(c => ({
        startDate: day(row(c.period).startDate), endDate: day(row(c.period).endDate), budgetCents: num(c.budgetCents), actualCents: num(c.actualCents),
        budgetMinusActualCents: num(c.differenceCents), percentUsed: num(c.percentUsed) })) } };
  },
  // who owes what, and each open document: names and amounts, never an e-mail, a phone number or a note
  'party-aging': d => {
    const documents = rows(d.documents), late = documents.filter(x => (num(x.daysOverdue) ?? 0) > 0);
    const sum = (list: Row[]) => list.reduce((total, x) => total + (num(x.openBaseCents) ?? 0), 0);
    // asked for some due dates only: the totals by party are of everything open, and would read as the answer
    const due = row(d.due), onlyDue = day(due.from) || day(due.to);
    return { ...(onlyDue ? { onlyDocumentsDue: { from: day(due.from), to: day(due.to) } } : capped('parties', rows(d.rows).map(p => ({ partyId: str(p.partyId), name: str(p.partyName), totalOpenCents: num(p.total),
      overdueCents: Object.entries(row(p.buckets)).filter(([k]) => k !== 'current').reduce((t, [, v]) => t + (num(v) ?? 0), 0) })).sort((a, b) => (b.totalOpenCents ?? 0) - (a.totalOpenCents ?? 0)))),
      ...(Array.isArray(d.documents) ? { openDocumentCount: documents.length, openTotalCents: sum(documents), overdueDocumentCount: late.length, overdueTotalCents: sum(late),
        ...capped('documents', documents.map(x => ({ documentId: str(x.id), number: str(x.number), partyId: str(x.partyId), partyName: str(x.partyName), date: day(x.date), dueDate: day(x.dueDate), ...(x.noDueDate === true ? { noDueDateSoCountedFromItsDate: true } : {}), daysOverdue: num(x.daysOverdue),
          openCents: num(x.openBaseCents), asIssued: { currency: str(x.currency), amountCents: num(x.amountCents) } }))) } : {}) };
  },
  'registry/ar-aging-summary': d => openByAge(d, 'customers'),
  'registry/ap-aging-summary': d => openByAge(d, 'suppliers'),
  'registry/books-overview': d => {
    const about = row(d.metadata), days = (value: unknown) => ({ startDate: day(row(value).startDate), endDate: day(row(value).endDate) }), end = row(about.monthEnd);
    return { asOfDate: day(about.asOfDate), thisMonth: days(about.thisMonth), before: days(about.sameDaysBefore), ...labelledPart(d),
      figures: rows(d.rows).map(r => row(r.cells)).map(c => ({ what: str(c.item), ...(num(c.amountCents) === undefined ? {} : { amountCents: num(c.amountCents) }), ...(num(c.beforeCents) === undefined ? {} : { beforeCents: num(c.beforeCents) }),
        ...(num(c.count) === undefined ? {} : { count: num(c.count) }), ...(str(c.report) ? { detailsIn: LIVE_REPORT_NAMED.has(str(c.report)!) ? str(c.report) : `registry/${str(c.report)}` } : {}) })),
      ...(row(row(d.scope).labelFilter).expression ? { notSaid: 'The money in the bank for this label: bank lines often carry none.' } : {}),
      ...(about.monthEnd ? { monthEnd: { month: str(end.month), monthIs: str(end.monthIs) } } : {}) };
  },
  'registry/sales-by-customer': d => partyVolume(d, 'customer'),
  'registry/expenses-by-vendor': d => partyVolume(d, 'vendor'),
  'registry/tax-summary': d => {
    const total = row(d.metadata);
    // addsToTaxOwedCents is the row's effect on the liability: for purchases only the claimable part
    // moves it (tax kept in costs moves it by zero), so a missing claimable figure on a purchase row
    // reads as zero, never as the whole tax charged. Sales rows always count in full.
    return { ...labelledPart(d), ...capped('taxes', rows(d.rows).map(r => row(r.cells)).map(c => { const sales = c.direction === 'Output Tax (Sales)'; const claimable = num(c.claimableTaxCents ?? (sales ? c.taxCents : 0)); return { side: sales ? 'sales' : 'purchases', taxName: str(c.taxName), documentCount: num(c.documentCount),
      beforeTaxCents: num(c.taxableBaseCents), taxCents: num(c.taxCents), taxChargedCents: num(c.taxCents), claimableTaxCents: claimable,
      addsToTaxOwedCents: claimable }; })),
      taxOnSalesCents: num(total.outputTaxCents), taxOnPurchasesCents: num(total.inputTaxCents), taxClaimedOnPurchasesCents: num(total.recoverableInputTaxCents ?? total.inputTaxCents), taxInCostCents: num(total.inputTaxInCostCents), taxOwedCents: num(total.netTaxLiabilityCents), amountsAre: 'tax on documents dated in the period; payments already made to the tax office are not taken off' };
  },
  // the steps of the month's checklist and, for each, which records are left: their number and id, never their text
  'registry/month-end-checklist': d => {
    const about = row(d.metadata), all = rows(d.rows), steps = all.filter(r => !num(r.depth));
    return { month: str(about.month), monthIs: str(about.monthIs), readyToClose: about.readyToClose === true,
      agreements: rows(about.agreements).map(a => ({ of: str(a.id), recordsCents: num(a.recordsCents), accountsCents: num(a.booksCents) })),
      ...(about.rates ? { monthEndRates: { waitingForRates: num(row(about.rates).open), posted: row(about.rates).done === true } } : {}), steps: steps.map(r => ({ step: str(row(r.cells).item), state: str(row(r.cells).state), leftCount: num(row(r.cells).count),
      ...capped('records', all.filter(x => num(x.depth) && str(x.id)?.startsWith(`${str(r.id)}:`)).map(x => ({ collection: str(row(x.cells).kind), id: str(x.id)?.slice(`${str(r.id)}:${str(row(x.cells).kind)}:`.length), number: str(row(x.cells).record), date: day(row(x.cells).date) }))) })),
      whoCloses: 'You can prepare what is left as a draft. Only a person signs a step off and closes the month.' };
  },
  // the sections only: an item is named by what somebody typed on the entry
  'cash-flow': d => {
    const section = (value: unknown) => ({ totalCents: num(row(value).total), cashInCents: num(row(value).inflow), cashOutCents: num(row(value).outflow) });
    return { openingCashCents: num(d.openingCashCents), operating: section(d.operating), investing: section(d.investing), financing: section(d.financing), netChangeCents: num(d.netChange), closingCashCents: num(d.closingCashCents), ...labelledBalance(d.labelScope) };
  },
  'trial-balance': d => ({ ...capped('accounts', rows(d.accounts).filter(a => num(a.debit) || num(a.credit) || num(a.netSigned)).map(a => ({ accountId: str(a.id), code: str(a.code), name: str(a.name), type: str(a.type), debitCents: num(a.debit), creditCents: num(a.credit), balanceCents: num(a.netSigned) }))),
    totalDebitCents: num(d.totalDebit), totalCreditCents: num(d.totalCredit), isBalanced: d.isBalanced === true,
    ...labelledBalance(d.labelScope, typeof d.isBalanced === 'boolean' || num(d.totalDebit) !== undefined || num(d.totalCredit) !== undefined
      ? { isBalanced: d.isBalanced === true, offByCents: (num(d.totalDebit) ?? 0) - (num(d.totalCredit) ?? 0) } : undefined), ...linesWithoutAccount(d) }),
  // one account with its entries, or every account without them; an entry's text stays out, its id opens it
  'general-ledger': d => {
    const accounts = rows(d.accounts), one = accounts.length === 1;
    return { ...capped('accounts', accounts.filter(a => one || rows(a.entries).length > 0 || num(a.openingBalanceCents) || num(a.endingBalanceCents)).map(a => ({ accountId: str(a.accountId), code: str(a.accountCode), name: str(a.accountName), type: str(a.type), openingBalanceCents: num(a.openingBalanceCents),
      debitCents: num(a.periodDebitsCents), creditCents: num(a.periodCreditsCents), closingBalanceCents: num(a.endingBalanceCents), entryCount: rows(a.entries).length,
      ...(one ? capped('entries', rows(a.entries).map(e => ({ transactionId: str(e.transactionId), date: day(e.date), debitCents: num(e.debitCents), creditCents: num(e.creditCents), balanceAfterCents: num(e.runningBalanceCents) }))) : {}) }))),
      ...(one ? {} : { forEntries: 'Ask again with one accountId to get its entries.' }), ...labelledBalance(d.labelScope) };
  },
  'balance-sheet-by-label': d => {
    const names = new Map(rows(d.rows).map(r => [str(r.id), str(r.name)]));
    const part = (value: unknown) => balances(value).filter(a => a.balanceCents !== 0 && names.has(a.accountId)).map(a => ({ ...a, name: names.get(a.accountId) }));
    const sheet = row(d.sheet), rest = row(d.notLabelled), restSheet = row(rest.sheet);
    const off = (num(sheet.totalAssets) ?? 0) - ((num(sheet.totalLiabilities) ?? 0) + (num(sheet.totalEquity) ?? 0) + (num(sheet.netIncome) ?? 0));
    return { dimensionId: str(d.dimensionId), value: str(d.value), ...capped('assets', part(sheet.assets)), ...capped('liabilities', part(sheet.liabilities)), ...capped('equity', part(sheet.equity)),
      totalAssetsCents: num(sheet.totalAssets), totalLiabilitiesCents: num(sheet.totalLiabilities), totalEquityCents: num(sheet.totalEquity), netIncomeCents: num(sheet.netIncome),
      withoutThisLabel: { lineCount: num(rest.lines), accountsWithOpeningBalanceCount: num(rest.openings), totalAssetsCents: num(restSheet.totalAssets), totalLiabilitiesCents: num(restSheet.totalLiabilities), totalEquityCents: num(restSheet.totalEquity) },
      ...(off === 0
        ? { notCompleteBalances: 'Only the lines with this value; they balance. What carries no value of this label is in withoutThisLabel. Tell the person.' }
        : { offByCents: Math.abs(off), notBalanced: 'Only the lines with this value; the two sides are off by the amount in offByCents. What carries no value of this label is in withoutThisLabel. Tell the person.' }),
      ...linesWithoutAccount(sheet) };
  },
  // what has waited longest since its last sale first; never sold before everything
  'stock-aging': d => capped('items', rows(d.items).map(i => ({ itemId: str(i.itemId), itemName: str(i.itemName), quantity: num(i.quantity), valueCents: num(i.valueCents),
    unitsByDaysInStock: Object.fromEntries(([['d30', '0-30'], ['d90', '31-90'], ['d180', '91-180'], ['d365', '181-365'], ['older', 'over 365']] as const).filter(([k]) => num(row(i.buckets)[k])).map(([k, name]) => [name, num(row(i.buckets)[k])])),
    ...(num(i.unknownAge) ? { unitsOfUnknownAge: i.unknownAge } : {}), oldestDays: num(i.oldestDays), ...(day(i.lastSold) ? { lastSold: i.lastSold, daysSinceSold: num(i.daysSinceSold) } : { noSaleRecorded: true }) }))
    .sort((a, b) => (num(row(b).daysSinceSold) ?? Infinity) === (num(row(a).daysSinceSold) ?? Infinity) ? (b.valueCents ?? 0) - (a.valueCents ?? 0) : (num(row(b).daysSinceSold) ?? Infinity) - (num(row(a).daysSinceSold) ?? Infinity))),
  'payment-methods': d => {
    const methods = (value: unknown) => rows(value).map(m => ({ method: str(m.name), paymentCount: num(m.count), receivedCents: num(m.cents), ...(num(m.undated) ? { withoutDateCount: m.undated } : {}) })).sort((a, b) => (b.receivedCents ?? 0) - (a.receivedCents ?? 0));
    return { ...capped('fromCustomers', methods(d.rows)), ...(rows(d.previousRows).length ? capped('comparedPeriod', methods(d.previousRows)) : {}) };
  },
  'inventory-details': d => capped('items', rows(d.items).map(i => ({ itemId: str(i.itemId), itemName: str(i.itemName), opening: stock(i.opening), received: num(i.received), issued: num(i.issued),
    closing: stock(i.closing), ...stockByLocation(i) }))),
};

/**
 * External response shaping for model-visible tool results. Only the reviewed aggregate fields of
 * reports/explanations reach a model; line text can contain secrets and never enters this shape.
 */
export function shapeAgentToolResult(name: string, body: unknown, report?: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const data = body as Record<string, unknown>;
  // C04: dates, basis and whether drafts are counted; rebuilt field by field, so nothing else rides along
  const scope = figureScopeOf(data);
  const figureScope = scope ? { figureScope: scope } : {};
  if (name === 'run_report') {
    const shape = typeof report === 'string' && Object.hasOwn(LIVE_REPORT_SHAPES, report) ? LIVE_REPORT_SHAPES[report] : null;
    if (shape) return { ...shape(data), ...figureScope };
    // budget against actual: the account and its figures, nothing else a row may carry later
    if (Array.isArray(data.reportRows)) return { reportRows: nestedValue(data.reportRows, BUDGET_ROW), ...figureScope };
    const figures = Object.fromEntries(['current', '1-30', '31-60', '61-90', '90+', 'total']
      .filter(key => typeof data[key] === 'number').map(key => [key, data[key]]));
    return Object.keys(figures).length ? { ...figures, ...figureScope } : figures;
  }
  if (name === 'explain_number') return typeof data.totalCents === 'number' ? { totalCents: data.totalCents, ...figureScope } : {};
  if (name === 'ask_books') {
    // agentOperations returns the figure nested: answer.answerCents (with its sense beside it)
    const answer = data.answer && typeof data.answer === 'object' ? data.answer as Record<string, unknown> : null;
    return { question: data.question, today: data.today, reading: data.reading,
      answer: answer && typeof answer.answerCents === 'number' ? { answerCents: answer.answerCents } : null, ...figureScope };
  }
  return body;
}
