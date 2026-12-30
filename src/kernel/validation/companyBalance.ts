/**
 * F-16: every entry must balance inside each company.
 *
 * A company is a value of the workspace's world label (`isWorld`, by default `world`). The rule reads
 * lines the way the reports do (`getLineDimension` / `storedLineDimension`), including split lines.
 *
 * Safe default for a line with no company:
 * - a line that names none takes the entry's own company (the company on the entry heading), or, when
 *   the heading names none, the one company named on the other lines of the entry;
 * - an entry that mixes lines with no company and lines of two or more companies cannot be assigned
 *   safely and is refused;
 * - an entry that names no company at all is a whole-book entry and is not judged by this rule.
 *
 * The same check is used at save (TransactionValidator and ledgerDoor), in the health check, the
 * month-end checklist and the checks that read all entries. Differences are kept in whole minor units;
 * nothing is rounded away. A company's own currency is its label value's default currency when known,
 * otherwise the books' home currency (with the entry currency alongside when the two differ).
 */
import type { DimensionDefinition, DimensionNode, Transaction, TransactionLine } from '../../types';
import { labelKey } from '../../lib/canonicalLineDimensions';
import { storedLineDimension } from '../../lib/dimensionUtils';
import { lineLabelShares } from '../../lib/labelShares';
import { lineAmount } from '../../lib/txFilters';
import { worldAxisIdOf } from '../../lib/periodLock';
import { labelCurrency } from '../../lib/currencyDefaults';
import { formatMoneyCode } from '../../lib/moneyFormat';
import { byCodeUnit } from '../../lib/codeUnitOrder';

export type CompanyBalanceIssueKind = 'imbalance' | 'missing-company' | 'mixed-company';

export interface CompanyBalanceIssue {
  kind: CompanyBalanceIssueKind;
  /** the company's stored value (code or name as written) */
  company?: string;
  /** the company's display name when the label values are known */
  companyName?: string;
  /** the signed difference in `currency` (debit-positive) */
  differenceCents?: number;
  /** the currency the difference is stated in (the company's own currency) */
  currency?: string;
  /** the same difference in the entry's currency, when it is another currency */
  entryDifferenceCents?: number;
  entryCurrency?: string;
  /** the same difference in the books' home currency, when it is another currency */
  homeDifferenceCents?: number;
  homeCurrency?: string;
  /** for mixed-company: the companies named on the lines */
  companies?: string[];
  missingLines?: number;
  transactionId: string;
  date?: string;
  description?: string;
}

export interface CompanyBalanceOptions {
  /** the workspace's labels; when omitted the default world label is used */
  dimensions?: readonly DimensionDefinition[] | null;
  /** the workspace's label values (names and default currencies) */
  nodes?: readonly DimensionNode[];
  /** the books' home currency */
  homeCurrency?: string;
  /** the world axis id; normally read from `dimensions` */
  axis?: string | null;
}

export interface CompanyBalanceTotal {
  company: string;
  companyName: string;
  entryNet: number;
  homeNet: number;
}

export interface CompanyBalanceEntryCheck {
  axis: string | null;
  companies: string[];
  totals: CompanyBalanceTotal[];
  issues: CompanyBalanceIssue[];
}

export interface CompanyBalanceReport {
  axis: string | null;
  companies: string[];
  issues: CompanyBalanceIssue[];
}

const norm = (value: string) => value.normalize('NFC').toLowerCase().trim();
const clean = (value: string | null | undefined) => {
  const text = (value || '').trim();
  return text && text !== 'Unassigned' ? text : null;
};

function axisOf(options: CompanyBalanceOptions): string | null {
  if (options.axis !== undefined) return clean(options.axis);
  if (options.dimensions && options.dimensions.length > 0) {
    return worldAxisIdOf({ dimensions: options.dimensions as unknown[] });
  }
  return 'world';
}

function companyNameOf(company: string, axis: string, nodes?: readonly DimensionNode[]): string {
  if (!nodes?.length) return company;
  const found = nodes.find(node => norm(node.dimensionId) === norm(axis)
    && (norm(node.id) === norm(company) || norm(node.description) === norm(company) || node.aliases?.some(alias => norm(alias) === norm(company))));
  return found?.description || company;
}

function companyCurrencyOf(company: string, axis: string, nodes?: readonly DimensionNode[]): string | null {
  if (!nodes?.length) return null;
  const found = nodes.find(node => norm(node.dimensionId) === norm(axis)
    && (norm(node.id) === norm(company) || norm(node.description) === norm(company) || node.aliases?.some(alias => norm(alias) === norm(company))));
  const currency = found ? labelCurrency(found, nodes)?.currency : null;
  return currency ? currency.toUpperCase() : null;
}

function headerCompanyOf(tx: Transaction, axis: string): string | null {
  const emptyLine = { accountId: '', amountCents: 0 } as TransactionLine;
  return clean(storedLineDimension(emptyLine, tx, axis));
}

interface Share { value: string | null; amountCents: number; homeCents: number }

function lineShares(line: TransactionLine, tx: Transaction, axis: string, homeCurrency?: string): Share[] {
  const home = homeCurrency?.trim().toUpperCase() || undefined;
  const amount = Math.trunc(Number(line.amountCents) || 0);
  const baseOf = (row: TransactionLine) => row.baseAmountCents !== undefined && row.baseAmountCents !== null
    ? Math.trunc(Number(row.baseAmountCents) || 0)
    : home ? lineAmount(row, tx, home) : Math.trunc(Number(row.amountCents) || 0);
  const allocs = Array.isArray(line.splitAllocations) ? line.splitAllocations : [];
  if (allocs.some(alloc => Object.keys(alloc?.dimensions || {}).some(key => labelKey(key) === labelKey(axis)))) {
    // read the split parts without the heading's company standing in for a part that names none
    const headerless = {
      ...tx,
      dimensions: Object.fromEntries(Object.entries(tx.dimensions || {}).filter(([key]) => labelKey(key) !== labelKey(axis))),
      tags: (tx.tags || []).filter(tag => !tag || !tag.includes(':') || labelKey(tag.split(':')[0]) !== labelKey(axis)),
    } as Transaction;
    return lineLabelShares(line, headerless, axis, home).map(share => ({
      value: clean(share.value),
      amountCents: Math.trunc(Number(share.line.amountCents) || 0),
      homeCents: baseOf(share.line),
    }));
  }
  return [{ value: clean(storedLineDimension(line, undefined, axis)), amountCents: amount, homeCents: baseOf(line) }];
}

function imbalanceIssue(company: string, totals: { entryNet: number; homeNet: number }, tx: Transaction, options: CompanyBalanceOptions, axis: string): CompanyBalanceIssue | null {
  const entryCurrency = String(tx.currency || '').trim().toUpperCase();
  const homeCurrency = String(options.homeCurrency || '').trim().toUpperCase();
  const companyCurrency = companyCurrencyOf(company, axis, options.nodes);
  if (totals.entryNet === 0 && totals.homeNet === 0) return null;
  let currency = '';
  let differenceCents = 0;
  if (companyCurrency && entryCurrency && companyCurrency === entryCurrency && totals.entryNet !== 0) {
    currency = entryCurrency;
    differenceCents = totals.entryNet;
  } else if (homeCurrency && entryCurrency && homeCurrency !== entryCurrency) {
    if (totals.homeNet !== 0) { currency = homeCurrency; differenceCents = totals.homeNet; }
    else { currency = entryCurrency; differenceCents = totals.entryNet; }
  } else if (homeCurrency) {
    if (totals.homeNet !== 0) { currency = homeCurrency; differenceCents = totals.homeNet; }
    else { currency = entryCurrency || homeCurrency; differenceCents = totals.entryNet; }
  } else if (entryCurrency) {
    differenceCents = totals.entryNet !== 0 ? totals.entryNet : totals.homeNet;
    currency = entryCurrency;
  } else {
    differenceCents = totals.homeNet !== 0 ? totals.homeNet : totals.entryNet;
    currency = homeCurrency || companyCurrency || '';
  }
  return {
    kind: 'imbalance',
    company,
    companyName: companyNameOf(company, axis, options.nodes),
    differenceCents,
    currency,
    ...(entryCurrency ? { entryCurrency } : {}),
    ...(homeCurrency ? { homeCurrency } : {}),
    ...(entryCurrency && totals.entryNet !== 0 ? { entryDifferenceCents: totals.entryNet } : {}),
    ...(homeCurrency && totals.homeNet !== 0 ? { homeDifferenceCents: totals.homeNet } : {}),
    transactionId: tx.id || '',
    ...(tx.date ? { date: String(tx.date).slice(0, 10) } : {}),
    ...(tx.description ? { description: tx.description } : {}),
  };
}

/** Checks one entry. Never mutates the entry. */
export function checkEntryCompanyBalance(tx: Transaction, options: CompanyBalanceOptions = {}): CompanyBalanceEntryCheck {
  const axis = axisOf(options);
  const empty = { axis, companies: [], totals: [], issues: [] };
  if (!axis || !tx || !Array.isArray(tx.lines) || tx.lines.length === 0) return empty;
  const header = headerCompanyOf(tx, axis);
  const parsed = tx.lines.map(line => lineShares(line, tx, axis, options.homeCurrency));
  const explicit = new Set<string>();
  let missingCount = 0;
  for (const shares of parsed) {
    for (const share of shares) {
      if (share.value) explicit.add(share.value);
      else missingCount += 1;
    }
  }
  const explicitCompanies = [...explicit].sort(byCodeUnit);
  if (!header && explicitCompanies.length === 0) return empty;
  const mixed = !header && missingCount > 0 && explicitCompanies.length >= 2;
  const missingWithoutHeading = !header && missingCount > 0 && explicitCompanies.length === 1;
  const soleCompany = !header && explicitCompanies.length === 1 ? explicitCompanies[0] : null;

  const totals = new Map<string, { entryNet: number; homeNet: number }>();
  const add = (company: string, share: Share) => {
    const row = totals.get(company) || { entryNet: 0, homeNet: 0 };
    row.entryNet += share.amountCents;
    row.homeNet += share.homeCents;
    totals.set(company, row);
  };
  const missingLinesByCompany = new Map<string, number>();
  for (const shares of parsed) {
    for (const share of shares) {
      const company = share.value || (header || soleCompany);
      if (!company) continue;
      add(company, share);
      if (!share.value && company) missingLinesByCompany.set(company, (missingLinesByCompany.get(company) || 0) + 1);
    }
  }

  const companies = [...totals.keys()].sort(byCodeUnit);
  const issues: CompanyBalanceIssue[] = [];
  if (mixed) {
    issues.push({
      kind: 'mixed-company',
      companies: explicitCompanies,
      missingLines: missingCount,
      transactionId: tx.id || '',
      ...(tx.date ? { date: String(tx.date).slice(0, 10) } : {}),
      ...(tx.description ? { description: tx.description } : {}),
    });
  }
  for (const company of companies) {
    const row = totals.get(company)!;
    const issue = imbalanceIssue(company, row, tx, options, axis);
    if (issue) issues.push(issue);
    const missing = missingWithoutHeading && company === soleCompany ? (missingLinesByCompany.get(company) || 0) : 0;
    if (missing > 0) {
      issues.push({
        kind: 'missing-company',
        company,
        companyName: companyNameOf(company, axis, options.nodes),
        missingLines: missing,
        companies: [company],
        transactionId: tx.id || '',
        ...(tx.date ? { date: String(tx.date).slice(0, 10) } : {}),
        ...(tx.description ? { description: tx.description } : {}),
      });
    }
  }
  return {
    axis,
    companies,
    totals: companies.map(company => ({
      company,
      companyName: companyNameOf(company, axis, options.nodes),
      entryNet: totals.get(company)!.entryNet,
      homeNet: totals.get(company)!.homeNet,
    })),
    issues,
  };
}

/** Checks many entries (the health check and the month-end checklist pass only postable entries). */
export function checkCompanyBalances(transactions: readonly Transaction[], options: CompanyBalanceOptions = {}): CompanyBalanceReport {
  const axis = axisOf(options);
  if (!axis) return { axis, companies: [], issues: [] };
  const homeCurrency = String(options.homeCurrency || '').trim().toUpperCase() || undefined;
  const totals = new Map<string, { entryNet: number; homeNet: number; byCurrency: Map<string, number> }>();
  const issues: CompanyBalanceIssue[] = [];
  for (const tx of transactions) {
    const entry = checkEntryCompanyBalance(tx, { ...options, axis });
    for (const issue of entry.issues) {
      if (issue.kind !== 'imbalance') issues.push(issue);
    }
    const entryCurrency = String(tx.currency || '').trim().toUpperCase() || undefined;
    for (const total of entry.totals) {
      const row = totals.get(total.company) || { entryNet: 0, homeNet: 0, byCurrency: new Map<string, number>() };
      row.homeNet += total.homeNet;
      if (entryCurrency) row.byCurrency.set(entryCurrency, (row.byCurrency.get(entryCurrency) || 0) + total.entryNet);
      totals.set(total.company, row);
    }
  }
  const companies = [...totals.keys()].sort(byCodeUnit);
  for (const company of companies) {
    const row = totals.get(company)!;
    const currencies = [...row.byCurrency.entries()].filter(([, cents]) => cents !== 0);
    const single = currencies.length === 1 ? currencies[0] : null;
    const issue = imbalanceIssue(company, {
      entryNet: single ? single[1] : 0,
      homeNet: row.homeNet,
    }, { id: '', currency: single?.[0] || homeCurrency || '' } as Transaction, { ...options, homeCurrency }, axis);
    if (issue) {
      if (single) {
        issue.entryCurrency = single[0];
        issue.entryDifferenceCents = single[1];
      }
      issues.push(issue);
    }
  }
  return { axis, companies, issues };
}

/** The English server sentence for one company out of balance, with its difference in its own currency. */
export function companyImbalanceMessage(issue: CompanyBalanceIssue): string {
  const company = issue.companyName || issue.company || '';
  const entryCurrency = issue.entryCurrency || '';
  const homeCurrency = issue.homeCurrency || '';
  const entryDifference = issue.entryDifferenceCents || 0;
  const homeDifference = issue.homeDifferenceCents || 0;
  if (entryCurrency && homeCurrency && entryCurrency !== homeCurrency && entryDifference !== 0 && homeDifference !== 0) {
    const entryAmount = formatMoneyCode(Math.abs(entryDifference), entryCurrency);
    const homeAmount = formatMoneyCode(Math.abs(homeDifference), homeCurrency);
    return `Company ${company} does not balance by ${entryAmount} (${homeAmount} in the books).`;
  }
  const amount = formatMoneyCode(Math.abs(issue.differenceCents || 0), issue.currency || homeCurrency || entryCurrency);
  return `Company ${company} does not balance by ${amount}.`;
}

/** The English server sentence for an entry that mixes unlabelled lines with two or more companies. */
export function mixedCompanyMessage(issue: CompanyBalanceIssue): string {
  const names = (issue.companies || []).join(', ');
  return `This entry mixes lines without a company and lines of more than one company (${names}). Give every line a company.`;
}

/** The refusal for an entry that breaks the company rule; null when it passes or names no company. */
export function companyBalanceRefusal(tx: Transaction, options: CompanyBalanceOptions = {}): string | null {
  const check = checkEntryCompanyBalance(tx, options);
  if (!check.issues.length) return null;
  const mixed = check.issues.find(issue => issue.kind === 'mixed-company');
  if (mixed) return mixedCompanyMessage(mixed);
  const imbalances = check.issues.filter(issue => issue.kind === 'imbalance');
  if (imbalances.length) return imbalances.map(companyImbalanceMessage).join(' ');
  return null;
}

/** Shortage of one company's own books, in its own currency, for a sentence that already names it. */
export function companyDifferenceText(issue: Pick<CompanyBalanceIssue, 'differenceCents' | 'currency' | 'entryDifferenceCents' | 'entryCurrency' | 'homeDifferenceCents' | 'homeCurrency'>): string {
  const entryCurrency = issue.entryCurrency || '';
  const homeCurrency = issue.homeCurrency || '';
  const entryDifference = issue.entryDifferenceCents || 0;
  const homeDifference = issue.homeDifferenceCents || 0;
  if (entryCurrency && homeCurrency && entryCurrency !== homeCurrency && entryDifference !== 0 && homeDifference !== 0) {
    return `${formatMoneyCode(Math.abs(entryDifference), entryCurrency)} (${formatMoneyCode(Math.abs(homeDifference), homeCurrency)})`;
  }
  return formatMoneyCode(Math.abs(issue.differenceCents || 0), issue.currency || homeCurrency || entryCurrency);
}
