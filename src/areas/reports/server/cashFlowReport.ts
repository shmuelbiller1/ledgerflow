import { chosenCashFlowSection, chosenKind } from '../../accounting/domain/accountKind';
import { isPostable, lineAmount, isTransactionInDateRange } from "../../../lib/txFilters";
import { isUndepositedFundsAccount, resolveAccountRole } from "../../../lib/accountUtils";
import type { Transaction, ChartAccount, TransactionLine } from "../../../types";
import { isUnexplainedCashLine, markUnexplainedCashLine, scopeCashEntriesToExpression, type ResolvedLabelExpression } from "../../../lib/labelExpression";

/** Bank and cash accounts for the cash flow statement, including money received but not yet deposited. */
export function isCashFlowCashAccount(acc: ChartAccount): boolean {
  // the usual number (10xx) counts only while nobody said what the account is
  return resolveAccountRole(acc) === 'cash' || isUndepositedFundsAccount(acc) || (acc.type === 'asset' && !chosenKind(acc) && Boolean(acc.code?.startsWith('10')));
}

/**
 * RCC-1: a label filter's cash flow, the one rule the cash-flow routes, the registry, Flo and the Cash flow screen share.
 * Only posted entries count (a draft or a voided entry never reaches the cash flow, so it cannot make it unanswerable).
 * Cash the filter cannot attribute (an unlabelled bank line serving lines inside and outside a filter that is not the
 * company label, or kept cash lines that do not net to zero because the other side is outside it) is marked as
 * unexplained cash, never a refusal. computeCashFlow shows the rest on its usual lines and that cash on its own
 * named line. For a company filter, an unlabelled cash line is shared across the labelled counterpart parts in whole
 * cents instead.
 */
export function scopeCashFlowToLabels<T extends Transaction>(accounts: readonly ChartAccount[], transactions: readonly T[], expr: ResolvedLabelExpression | null, homeCurrency: string | undefined, period?: { startDate?: string; endDate?: string }): T[] {
  if (!expr) return [...transactions];
  const cashIds = new Set(accounts.filter(isCashFlowCashAccount).map(a => a.id));
  // an entry with no cash line is never in the cash flow and moves no opening cash, so its labels are not checked
  // (Codex P2 on #1349: an unpaid invoice storing a shared name refused P1's cash flow)
  const withCash = transactions.filter(t => isPostable(t) && (t.lines || []).some(l => cashIds.has(l.accountId)));
  const companyLabel = expr.clauses.some(c => c.isWorld === true);
  const kept = scopeCashEntriesToExpression(withCash, expr, line => cashIds.has(line.accountId), { companyLabel });
  // F-26 P1: for a company filter, an unlabelled bank line serving several companies is split by the labelled
  // counterpart shares (largest remainder), so each company shows its share and the shares add up to the whole;
  // every kept entry keeps its cash line, and no cent of the movement is dropped.
  const scoped = kept.filter(t => (t.lines || []).some(l => cashIds.has(l.accountId)));
  // F-26: a company label never refuses. A company's cash-only movement (a transfer between companies' bank lines)
  // stays in scope and computeCashFlow shows it under operating as an unplaced line, so sections add up to its cash.
  if (companyLabel) return scoped;
  // An entry whose kept lines are all cash and do not net to zero moves cash between the filter and the rest — a
  // transfer from one label's cash to another's, or a bank line labelled apart from what it paid for. There are no
  // noncash lines to say what the cash was for, so mark it as unexplained cash rather than drop it or refuse the
  // whole report. Only the period reported is classified; an earlier one is part of the labelled opening cash.
  return scoped.map(t => {
    if (period && !isTransactionInDateRange(t, period.startDate, period.endDate)) return t;
    const lines = t.lines || [];
    // in the books' currency, as computeCashFlow and the labelled opening cash count it (owner review on #1349: a
    // foreign entry with no stored home amounts rounds each line at the books' minor unit, not a dollar's)
    const allCash = lines.length > 0 && lines.every(l => cashIds.has(l.accountId));
    if (!allCash || lines.reduce((sum, l) => sum + lineAmount(l, t, homeCurrency), 0) === 0) return t;
    return { ...t, lines: lines.map(markUnexplainedCashLine) };
  });
}

const INVESTING_ASSET = /fixed|equipment|property|vehicle|machinery|furniture|building|land|investment|depreciation|intangible/;
const FINANCING_LIABILITY = /long[- ]?term|loan|mortgage|note[s]? payable|bond|debt|lease liabilit/;
const FIXED_ASSET_ACCOUNT = /fixed|equipment|property|vehicle|machinery|furniture|building|land|depreciation/;
const DIVIDEND_ACCOUNT = /dividend/;

/** Where the other side of a cash entry belongs: equity and long-term debt are financing, fixed
 * assets and investments investing, everything else (income, costs, receivables, payables,
 * inventory, tax, short-term balances) operating. */
export type CashFlowSectionKey = 'operating' | 'investing' | 'financing';
export type CashFlowLineCategory =
  | 'fixed-asset-purchases' | 'fixed-asset-sales' | 'other-investing'
  | 'owner-contributions' | 'owner-drawings' | 'loan-received' | 'loan-repayments' | 'dividends'
  | 'operating';
export interface CashFlowLine {
  transactionId: string;
  date: string;
  description: string;
  amount: number;
  section: CashFlowSectionKey;
  category: CashFlowLineCategory;
  labelKey: string;
  accountName?: string;
  /** the cash line could not be placed from its counterpart, so it is shown under operating and marked */
  unplaced?: boolean;
  unplacedReason?: 'no-counterpart' | 'unknown-account' | 'residual';
}
export interface CashFlowCategoryLine {
  key: CashFlowLineCategory;
  labelKey: string;
  amount: number;
  lines: CashFlowLine[];
}
export interface CashFlowSectionResult {
  total: number;
  inflow: number;
  outflow: number;
  items: { name: string; amount: number }[];
  lines: CashFlowLine[];
  categories: CashFlowCategoryLine[];
}
const CATEGORY_LABEL: Record<CashFlowLineCategory, string> = {
  'fixed-asset-purchases': 'cashFlowView.lineFixedAssetPurchases',
  'fixed-asset-sales': 'cashFlowView.lineFixedAssetSales',
  'other-investing': 'cashFlowView.lineOtherInvesting',
  'owner-contributions': 'cashFlowView.lineOwnerContributions',
  'owner-drawings': 'cashFlowView.lineOwnerDrawings',
  'loan-received': 'cashFlowView.lineLoanReceived',
  'loan-repayments': 'cashFlowView.lineLoanRepayments',
  'dividends': 'cashFlowView.lineDividends',
  'operating': 'cashFlowView.operatingActivities',
};
const accountText = (acc: ChartAccount) => `${acc.category || ''} ${acc.subtype || ''} ${acc.name || ''}`.toLowerCase();
const accountLabel = (acc: ChartAccount) => `${acc.code ? `${acc.code} ` : ''}${acc.name || accountText(acc)}`;

/** The fixed line a section movement belongs on, from its counterpart accounts and the cash direction. */
export function cashFlowLineCategory(section: CashFlowSectionKey, amount: number, accounts: readonly ChartAccount[], disposal = false): CashFlowLineCategory {
  if (section === 'investing') {
    const fixedAsset = disposal || accounts.some(a => chosenKind(a) === 'fixed_asset' || (a.type === 'asset' && FIXED_ASSET_ACCOUNT.test(accountText(a))));
    if (fixedAsset) return amount >= 0 ? 'fixed-asset-sales' : 'fixed-asset-purchases';
    return 'other-investing';
  }
  if (section === 'financing') {
    if (accounts.some(a => DIVIDEND_ACCOUNT.test(accountText(a)))) return 'dividends';
    const equity = accounts.some(a => a.type === 'equity');
    const loan = accounts.some(a => a.type === 'liability' && (chosenKind(a) === 'loan' || FINANCING_LIABILITY.test(accountText(a))));
    if (equity && !loan) return amount >= 0 ? 'owner-contributions' : 'owner-drawings';
    if (loan && !equity) return amount >= 0 ? 'loan-received' : 'loan-repayments';
    if (loan && equity) return amount >= 0 ? 'owner-contributions' : 'loan-repayments';
    return amount >= 0 ? 'owner-contributions' : 'owner-drawings';
  }
  return 'operating';
}

export function cashFlowSection(acc: ChartAccount): CashFlowSectionKey {
  const text = accountText(acc);
  if (acc.type === 'equity') return 'financing';
  // what the person said the account is comes before the words in its name (CE-01)
  const said = chosenCashFlowSection(acc);
  if (said) return said;
  if (acc.type === 'liability' && FINANCING_LIABILITY.test(text)) return 'financing';
  if (acc.type === 'asset' && INVESTING_ASSET.test(text)) return 'investing';
  return 'operating';
}

/**
 * Cash flow statement, direct method: every posted entry that moves a bank/cash account, split by
 * what the money was for (the entry's other lines, cashFlowSection), in the base currency. Net
 * change is therefore the change in cash over the period; transfers between cash accounts and
 * entries without cash (accruals, depreciation) don't count. One function for the server report and
 * the Cash Flow screen: the server used to take only income, expense, receivables and payables
 * lines from every entry, so tax, inventory and the like were missing and its total didn't match
 * the cash at the bank.
 */
/** CUR-1b: the books' currency, for lines without a stored home amount (server callers pass the workspace's) */
export function computeCashFlow(accounts: ChartAccount[], transactions: Transaction[], startDate: string | undefined, endDate: string | undefined, homeCurrency: string | undefined) {
  const start = startDate ? String(startDate) : "1970-01-01";
  const end = endDate ? String(endDate) : "2099-12-31";
  const byId = new Map(accounts.map((a) => [a.id, a]));

  const emptySection = (): CashFlowSectionResult => ({ total: 0, inflow: 0, outflow: 0, items: [], lines: [], categories: [] });
  const cashFlow: {
    operating: CashFlowSectionResult;
    investing: CashFlowSectionResult;
    financing: CashFlowSectionResult;
    unexplained: { name: string; total: number; inflow: number; outflow: number; items: { name: string; amount: number }[] };
    unexplainedCashCents: number;
    unexplainedCash: { name: string; count: number; amountCents: number; entries: { id: string; date: string; amountCents: number }[] };
    netChange: number;
    unplaced: { count: number; amount: number };
  } = {
    operating: emptySection(), investing: emptySection(), financing: emptySection(),
    unexplained: { name: 'Unexplained cash', total: 0, inflow: 0, outflow: 0, items: [] },
    unexplainedCashCents: 0,
    unexplainedCash: { name: 'Unexplained cash', count: 0, amountCents: 0, entries: [] },
    netChange: 0,
    unplaced: { count: 0, amount: 0 },
  };

  transactions.forEach((tx) => {
    if (!isPostable(tx) || !isTransactionInDateRange(tx, start, end)) return;
    const lines = tx.lines || [];
    const isCash = (line: TransactionLine) => {
      const acc = byId.get(line.accountId);
      return Boolean(acc && isCashFlowCashAccount(acc));
    };
    if (!lines.some(isCash)) return;
    const lineDate = String(tx.date || '').slice(0, 10);
    const record = (sectionKey: CashFlowSectionKey, amount: number, accounts: readonly ChartAccount[], disposal = false, unplacedReason?: CashFlowLine['unplacedReason'], forcedCategory?: CashFlowLineCategory) => {
      const section = cashFlow[sectionKey];
      const category = forcedCategory ?? cashFlowLineCategory(sectionKey, amount, accounts, disposal);
      const names = accounts.map(accountLabel).filter(Boolean);
      const line: CashFlowLine = {
        transactionId: String(tx.id ?? ''), date: lineDate, description: String(tx.description || ''),
        amount, section: sectionKey, category, labelKey: CATEGORY_LABEL[category],
        ...(names.length ? { accountName: names.join(', ') } : {}),
        ...(unplacedReason ? { unplaced: true, unplacedReason } : {}),
      };
      section.lines.push(line);
      const bucket = section.categories.find(c => c.key === category);
      if (bucket) { bucket.amount += amount; bucket.lines.push(line); }
      else section.categories.push({ key: category, labelKey: CATEGORY_LABEL[category], amount, lines: [line] });
      return line;
    };

    // Cash the label filter could not attribute to it (a shared unlabelled bank line, or a cash-only transfer between
    // labels) is shown on its own named line, never guessed into a section and never a refusal of the whole report.
    const unexplainedCashLines = lines.filter(line => isCash(line) && isUnexplainedCashLine(line));
    if (unexplainedCashLines.length) {
      const amount = unexplainedCashLines.reduce((sum, line) => sum + lineAmount(line, tx, homeCurrency), 0);
      cashFlow.unexplainedCash.entries.push({ id: String(tx.id ?? ''), date: String(tx.date || '').slice(0, 10), amountCents: amount });
      cashFlow.unexplained.total += amount;
      if (amount > 0) cashFlow.unexplained.inflow += amount;
      else if (amount < 0) cashFlow.unexplained.outflow += -amount;
    }

    // #803: selling a fixed asset is one investing movement of cash; its gain or loss and catch-up
    // depreciation are not cash received, so they are not spread over the operating section
    const kind = String((tx.metadata as { type?: unknown } | undefined)?.type || '');
    if (kind === 'asset-disposal' || kind === 'asset-partial-disposal') {
      const cash = lines.filter(line => isCash(line) && !isUnexplainedCashLine(line)).reduce((sum, line) => sum + lineAmount(line, tx, homeCurrency), 0);
      if (cash !== 0) {
        cashFlow.investing.total += cash;
        if (cash > 0) cashFlow.investing.inflow += cash;
        else cashFlow.investing.outflow += -cash;
        cashFlow.investing.items.push({ name: tx.description, amount: cash });
        const counterpart = lines.filter(l => !isCash(l)).map(l => byId.get(l.accountId)).filter((a): a is ChartAccount => Boolean(a));
        record('investing', cash, counterpart, true);
      }
      return;
    }

    // RP-04: only the cash legs of an entry are cash flows. A partly financed acquisition pays
    // $2,000 cash and owes $8,000 on a loan: the statement shows the $2,000 investing outflow and
    // leaves the $8,000 noncash financing out of the cash sections (it is a separate disclosure).
    // The noncash legs classify the entry: when every noncash leg agrees on a section the cash
    // movement goes there; when they disagree each section carries its own signed share (below).
    const cashLines = lines.filter(line => isCash(line) && !isUnexplainedCashLine(line));
    const cashDelta = cashLines.reduce((sum, line) => sum + lineAmount(line, tx, homeCurrency), 0);
    if (cashDelta === 0) return;
    const nonCashLines = lines.filter(l => !isCash(l));
    const nonCashAccounts = nonCashLines.map(l => byId.get(l.accountId));
    const sectionLines = nonCashAccounts.filter((a): a is ChartAccount => Boolean(a));
    const sections = new Set(sectionLines.map(a => cashFlowSection(a)));
    type SectionKey = CashFlowSectionKey;
    const assign = (sectionKey: SectionKey, amount: number, accounts: readonly ChartAccount[], unplacedReason?: CashFlowLine['unplacedReason'], category?: CashFlowLineCategory) => {
      if (amount === 0) return;
      const section = cashFlow[sectionKey];
      section.total += amount;
      if (amount > 0) section.inflow += amount;
      else section.outflow += -amount;
      if (section !== cashFlow.operating) section.items.push({ name: tx.description, amount });
      record(sectionKey, amount, accounts, false, unplacedReason, category);
    };
    if (sections.size === 0) {
      // F-26: a cash-only entry (for example a transfer between companies' bank lines under a company filter) still
      // moves this scope's cash; it stays in the statement under operating and is marked as unplaced.
      assign('operating', cashDelta, [], 'no-counterpart');
      return;
    }
    if (sections.size === 1) {
      const onlySection = [...sections][0] as SectionKey;
      // F-26 P2: one entry can have counterparts in two categories of the same flow section (an owner
      // contribution and a loan, or equipment and shares). Split the cash by each counterpart's own amount and
      // category so neither category absorbs the other.
      if (onlySection === 'financing' || onlySection === 'investing') {
        const byCategory = new Map<CashFlowLineCategory, { amount: number; accounts: ChartAccount[] }>();
        for (const l of nonCashLines) {
          const a = byId.get(l.accountId);
          if (!a || cashFlowSection(a) !== onlySection) continue;
          const flow = -lineAmount(l, tx, homeCurrency);
          if (flow === 0) continue;
          const category = cashFlowLineCategory(onlySection, flow, [a]);
          const part = byCategory.get(category);
          if (part) { part.amount += flow; part.accounts.push(a); }
          else byCategory.set(category, { amount: flow, accounts: [a] });
        }
        const total = [...byCategory.values()].reduce((sum, part) => sum + part.amount, 0);
        if (byCategory.size > 1 && total === cashDelta) {
          for (const [category, part] of byCategory) assign(onlySection, part.amount, part.accounts, undefined, category);
          return;
        }
      }
      assign(onlySection, cashDelta, sectionLines);
      return;
    }
    // counterparts in several sections: each section's cash flow is the signed opposite of its own
    // noncash legs, so a loan received net of a fee is +100 financing and -10 operating (not a
    // proportional split of the net 90 that turns the fee into an inflow), and equipment bought with a
    // bank fee is -100 investing and -10 operating. A financing leg running against the cash (a loan
    // that funded part of an acquisition) is noncash financing: it is netted into the investing outflow
    // it paid for, so only the cash actually paid shows (RP-04), and no financing inflow is invented.
    const flows = new Map<SectionKey, number>();
    const accountsBySection = new Map<SectionKey, ChartAccount[]>();
    const unplacedBySection = new Map<SectionKey, CashFlowLine['unplacedReason']>();
    for (const l of nonCashLines) {
      const a = byId.get(l.accountId);
      const sec: SectionKey = a ? cashFlowSection(a) : 'operating';
      if (!a) unplacedBySection.set('operating', 'unknown-account');
      else accountsBySection.set(sec, [...(accountsBySection.get(sec) || []), a]);
      flows.set(sec, (flows.get(sec) || 0) - lineAmount(l, tx, homeCurrency));
    }
    const financing = flows.get('financing') || 0;
    if (flows.has('investing') && financing !== 0 && Math.sign(financing) !== Math.sign(cashDelta)) {
      flows.set('investing', (flows.get('investing') || 0) + financing);
      flows.delete('financing');
      accountsBySection.set('investing', [...(accountsBySection.get('investing') || []), ...(accountsBySection.get('financing') || [])]);
      accountsBySection.delete('financing');
    }
    // the parts add up to the change in cash exactly; whatever difference (lines on unknown accounts, an
    // unbalanced entry) stays with the largest part and is marked unplaced in that section
    const parts = [...flows.entries()];
    const drift = cashDelta - parts.reduce((sum, [, v]) => sum + v, 0);
    if (drift !== 0 && parts.length > 0) {
      const largest = parts.reduce((best, p, i) => (Math.abs(p[1]) > Math.abs(parts[best][1]) ? i : best), 0);
      parts[largest] = [parts[largest][0], parts[largest][1] + drift];
      if (!unplacedBySection.has(parts[largest][0])) unplacedBySection.set(parts[largest][0], 'residual');
    }
    for (const [sec, amount] of parts) assign(sec, amount, accountsBySection.get(sec) || [], unplacedBySection.get(sec));
  });

  if (cashFlow.unexplained.total !== 0 || cashFlow.unexplainedCash.entries.length > 0) {
    cashFlow.unexplained.items.push({ name: 'Unexplained cash', amount: cashFlow.unexplained.total });
  }
  cashFlow.unexplainedCashCents = cashFlow.unexplained.total;
  cashFlow.unexplainedCash.count = cashFlow.unexplainedCash.entries.length;
  cashFlow.unexplainedCash.amountCents = cashFlow.unexplained.total;
  cashFlow.netChange = cashFlow.operating.total + cashFlow.investing.total + cashFlow.financing.total + cashFlow.unexplained.total;
  const unplacedLines = [...cashFlow.operating.lines, ...cashFlow.investing.lines, ...cashFlow.financing.lines].filter(l => l.unplaced);
  cashFlow.unplaced = { count: unplacedLines.length, amount: unplacedLines.reduce((sum, l) => sum + l.amount, 0) };

  return cashFlow;
}
