import { booksCurrency } from '../../lib/bookCurrency';
import type { Firestore } from '../db/firestore';
import { resolveReadableGroup } from '../services/workspaceGroupService';
import { explainFigure } from './explain';
import { isAssociate, shareOf } from '../../lib/workspaceGroups';
import { addDaysYMD } from '../../lib/fiscalCalendar';
import { groupAccountLines, type GroupAccountLine, type LineAccount, type LineSection } from './groupAccounts';
import { computeBalanceSheet, computeProfitAndLoss } from './computeReports';
import type { ChartAccount, Transaction } from '../../types';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { convertMinorUnits, minorUnitRate } from '../../lib/currencyMinorUnits';
import { resolveAccountRole } from '../../lib/accountUtils';
import { isCostOfGoods } from '../../lib/costOfGoods';
import { halfId, isIntercompanyAccount, otherHalfId } from '../../areas/reports/domain/intercompanyDeal';

export class GroupReportError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'GroupReportError';
  }
}

export interface GroupFigures {
  income: number;
  cogs: number;
  grossProfit: number;
  expense: number;
  netIncome: number;
  totalAssets: number;
  totalLiabilities: number;
  totalEquity: number;
}

export interface TranslationRates {
  closing: number;
  average: number;
  historical: number;
}

export interface GroupMember extends GroupFigures {
  workspaceId: string;
  name: string;
  currency: string;
  isBalanced: boolean;
  share: number;
  associate?: boolean;
  translated?: GroupFigures & { cta: number; rates: TranslationRates | null };
}

export interface GroupSummary {
  group: { id: string; name: string };
  startDate: string;
  endDate: string;
  members: GroupMember[];
  total: (GroupFigures & { currency: string; cta: number; eliminated: Eliminated; otherOwners?: OtherOwners; associates?: Associates; unrealizedProfitChange?: number }) | null;
  parent: { workspaceId: string; name: string } | null;
  notIncluded: number;
  intercompany: IntercompanySummary;
  accountLines?: GroupAccountLine[];
  lineMerges?: { canCombine: boolean; merges: Record<string, string> };
}

export interface Associates {
  profit: number;
  equity: number;
}

export interface OtherOwners {
  equity: number;
  netIncome: number;
}

export interface Eliminated {
  assets: number;
  liabilities: number;
  difference: number;
  income: number;
  cogs: number;
  expense: number;
  profitDifference: number;
  investment: number;
  goodwill?: number;
  belowBookValue?: number;
  unrealizedProfit?: number;
}

export { isIntercompanyAccount };

export type IntercompanyReason = 'missing' | 'undone' | 'amount' | 'outside-group' | 'not-open';

export interface IntercompanyIssue {
  workspaceId: string;
  transactionId: string;
  date: string;
  description: string;
  amountCents: number;
  currency: string;
  withWorkspaceId: string;
  withName: string | null;
  reason: IntercompanyReason;
  otherAmountCents?: number;
}

export interface IntercompanySummary {
  matched: number;
  unmatched: IntercompanyIssue[];
}

const inForce = (tx: Transaction) => isPostable(tx) && !tx.reversalEventId && !tx.metadata?.isReversal;

const dayOf = (tx: Pick<Transaction, 'date'>) => String(tx.date || '').slice(0, 10);

export function matchIntercompany(members: Array<{ workspaceId: string; name: string; currency: string; entries: Transaction[] }>, open: Set<string>, startDate: string, endDate: string): IntercompanySummary {
  const byWorkspace = new Map(members.map(m => [m.workspaceId, m]));
  let matched = 0;
  const unmatched: IntercompanyIssue[] = [];
  for (const m of members) {
    for (const e of m.entries) {
      const date = String(e.date || '').slice(0, 10);
      if (!inForce(e) || date < startDate || date > endDate) continue;
      const meta = (e.metadata || {}) as Record<string, unknown>;
      const withWorkspaceId = String(meta.targetWorkspaceId || meta.sourceWorkspaceId || '');
      const otherId = otherHalfId(e);
      const other = byWorkspace.get(withWorkspaceId);
      const issue = (reason: IntercompanyReason, extra: Partial<IntercompanyIssue> = {}) => unmatched.push({
        workspaceId: m.workspaceId, transactionId: e.id, date, description: e.description || '', amountCents: Math.round(Number(e.totalAmountCents) || 0),
        currency: m.currency, withWorkspaceId, withName: other?.name || null, reason, ...extra,
      });
      if (!other) { issue(open.has(withWorkspaceId) ? 'outside-group' : 'not-open'); continue; }
      // a corrected half stands in the place of the one it corrects
      const halves = other.entries.filter(x => halfId(x) === otherId), match = halves.find(inForce) ?? halves[0];
      if (!match) { issue('missing'); continue; }
      if (!inForce(match)) { issue('undone'); continue; }
      const otherAmountCents = Math.round(Number(match.totalAmountCents) || 0);
      if (other.currency === m.currency && otherAmountCents !== Math.round(Number(e.totalAmountCents) || 0)) {
        if (meta.targetWorkspaceId) issue('amount', { otherAmountCents });
        continue;
      }
      if (meta.targetWorkspaceId) matched += 1;
    }
  }
  return { matched, unmatched };
}

const FIGURES: Array<keyof GroupFigures> = ['income', 'cogs', 'grossProfit', 'expense', 'netIncome', 'totalAssets', 'totalLiabilities', 'totalEquity'];

type ReadMember = Omit<GroupMember, 'share'> & { equityWhenBought: number | null; profitSinceBought: number; earlierProfit: number; equityAccounts: number; intercompany: Transaction[]; owedBy: number; owedTo: number; withinGroup: { income: number; cogs: number; expense: number }; assetBalances: Record<string, number>;
  chart: LineAccount[]; sections: Record<LineSection, Record<string, number>>;
  icSales: IntercompanyGoodsSale[]; icPurchases: IntercompanyGoodsPurchase[]; inventoryOnHand: number; inventoryOpening: number };

interface IntercompanyGoodsSale { id: string; pairId: string; buyer: string; date: string; undoneOn?: string; incomeCents: number;
  /** what the goods cost the seller; looked for when it is asked, so that only a sale of goods takes a cost entry of its day */
  costCents: () => number }
interface IntercompanyGoodsPurchase { id: string; pairId: string; seller: string; date: string; undoneOn?: string; inventoryCents: number }

const DOCUMENT_LINKS = ['invoiceId', 'cogsForInvoiceId', 'deliveryId', 'creditNoteId', 'billId', 'orderId'];

const otherCompany = (tx: Transaction) => String(tx.metadata?.targetWorkspaceId || tx.metadata?.sourceWorkspaceId || '');

async function memberFigures(db: Firestore, workspaceId: string, startDate: string, endDate: string, group: Set<string>, boughtOn?: string, joinedOn: Record<string, string> = {}): Promise<ReadMember> {
  const ws = (await db.collection('workspaces').doc(workspaceId).get()).data() || {};
  const home = booksCurrency(ws);
  const accounts = (await db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get()).docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount);
  const booked = (await db.collection('transactions').where('workspaceId', '==', workspaceId).where('date', '<=', endDate).get()).docs
    .map(d => ({ ...d.data(), id: d.id }) as Transaction);
  const bookedOn = new Map(booked.map(tx => [tx.id, tx]));
  // undone after the last day: on that day it still stood, so a past month never changes when something is undone later
  const transactions = booked.map(tx => (tx.reversalEventId && !bookedOn.has(tx.reversalEventId) ? { ...tx, reversalEventId: undefined } : tx));
  const acquiredOn = boughtOn ? String(boughtOn).slice(0, 10) : undefined;
  const excluded = Boolean(acquiredOn) && acquiredOn! > endDate;
  const plStart = excluded ? addDaysYMD(endDate, 1) : (Boolean(acquiredOn) && acquiredOn! >= startDate ? addDaysYMD(acquiredOn!, 1) : startDate);
  const pl = computeProfitAndLoss(accounts, transactions, plStart, endDate, home);
  const emptyBs = { totalAssets: 0, totalLiabilities: 0, totalEquity: 0, netIncome: 0, isBalanced: true, assets: {} as Record<string, number>, liabilities: {} as Record<string, number>, equity: {} as Record<string, number> };
  const bs = excluded ? emptyBs : computeBalanceSheet(accounts, transactions, endDate, undefined, home);
  const intercompany = transactions.filter(tx => tx.metadata?.isIntercompany === true);
  const then = boughtOn && boughtOn <= endDate ? computeBalanceSheet(accounts, transactions, boughtOn, undefined, home) : null;
  const from = boughtOn && boughtOn >= startDate ? addDaysYMD(boughtOn, 1) : startDate;
  const profitSinceBought = !then ? 0 : from === startDate ? pl.netIncome : from <= endDate ? computeProfitAndLoss(accounts, transactions, from, endDate, home).netIncome : 0;
  /** The deal an entry is of: its own, or for an entry that undoes one, that one. */
  const dealOf = (tx: Transaction) => (tx.metadata?.isReversal ? bookedOn.get(String(tx.metadata.reversesTxId || '')) ?? tx : tx);
  const inGroupOn = (tx: Transaction) => {
    const day = dayOf(tx);
    const other = otherCompany(dealOf(tx));
    const otherJoined = joinedOn[other] ? String(joinedOn[other]).slice(0, 10) : undefined;
    return (!acquiredOn || day > acquiredOn) && (!otherJoined || day > otherJoined);
  };
  // a deal is taken out on the day it was recorded, and what undoes it on the day it was undone
  const groupDealings = transactions.filter(tx => dealOf(tx).metadata?.isIntercompany === true && isPostable(tx) && group.has(otherCompany(dealOf(tx))) && inGroupOn(tx));
  const undoneOn = (tx: Transaction) => {
    const by = tx.reversalEventId ? bookedOn.get(tx.reversalEventId) : undefined;
    return by ? { undoneOn: dayOf(by) } : {};
  };
  const within = computeProfitAndLoss(accounts, groupDealings, plStart, endDate, home);
  const isCogsAccount = isCostOfGoods;
  const isInventoryAccount = (acc: ChartAccount) => resolveAccountRole(acc) === 'inventory';
  const accountOf = new Map(accounts.map(a => [a.id, a]));
  const sumWhere = (tx: Transaction, pick: (acc: ChartAccount) => boolean) =>
    (tx.lines || []).reduce((sum, l) => { const acc = accountOf.get(l.accountId); return acc && pick(acc) ? sum + lineAmount(l, tx, home) : sum; }, 0);
  const costCandidates = transactions.filter(tx => inForce(tx) && !tx.metadata?.isIntercompany && sumWhere(tx, isCogsAccount) !== 0);
  const used = new Set<string>();
  const linkedCost = (sale: Transaction): number => {
    const saleInvoice = typeof sale.metadata?.invoiceId === 'string' ? sale.metadata.invoiceId : undefined;
    const explicit = costCandidates.filter(tx => !used.has(tx.id) && (tx.metadata?.intercompanyTxId === sale.id || tx.metadata?.intercompanyTxId === halfId(sale)
      || (saleInvoice && (tx.metadata?.cogsForInvoiceId === saleInvoice || tx.metadata?.invoiceId === saleInvoice))));
    const day = String(sale.date || '').slice(0, 10);
    const plain = explicit.length > 0 ? [] : costCandidates.filter(tx => !used.has(tx.id) && String(tx.date || '').slice(0, 10) === day
      && !tx.metadata?.intercompanyTxId && !DOCUMENT_LINKS.some(k => tx.metadata?.[k])
      && (tx.lines || []).every(l => { const acc = accountOf.get(l.accountId); return Boolean(acc && (isCogsAccount(acc) || isInventoryAccount(acc))); }));
    const chosen = explicit.length > 0 ? explicit : plain;
    chosen.forEach(tx => used.add(tx.id));
    return chosen.reduce((sum, tx) => sum + sumWhere(tx, isCogsAccount), 0);
  };
  const costOf = (sale: Transaction) => { let found: number | undefined; return () => (found ??= linkedCost(sale)); };
  const isIncomeAccount = (acc: ChartAccount) => ['income', 'revenue', 'other_income'].includes(String(acc.type));
  const goodsDeals = groupDealings.filter(tx => !tx.metadata?.isReversal);
  const icSales: IntercompanyGoodsSale[] = goodsDeals
    .map(tx => ({ tx, income: -sumWhere(tx, isIncomeAccount) }))
    .filter(x => x.income > 0)
    .map(({ tx, income }) => ({ id: tx.id, pairId: otherHalfId(tx), buyer: otherCompany(tx), date: dayOf(tx), ...undoneOn(tx), incomeCents: income, costCents: costOf(tx) }));
  const icPurchases: IntercompanyGoodsPurchase[] = goodsDeals
    .map(tx => ({ id: halfId(tx), pairId: otherHalfId(tx), seller: otherCompany(tx), date: dayOf(tx), ...undoneOn(tx), inventoryCents: sumWhere(tx, isInventoryAccount) }))
    .filter(x => x.inventoryCents !== 0);
  /**
   * What an intercompany account holds with companies whose books are added here: what a company outside the group owes, or
   * is owed, is real for the group and stays. An account of one partner says whose it is; from one without a partner the
   * deals that name a company outside are left in.
   */
  const inTheGroupNow = (other: string) => group.has(other) && !(joinedOn[other] && String(joinedOn[other]).slice(0, 10) > endDate);
  const withOutsiders = excluded ? [] : transactions.filter(tx => isPostable(tx) && otherCompany(dealOf(tx)) && !inTheGroupNow(otherCompany(dealOf(tx))));
  const withinTheGroup = (acc: ChartAccount, balance: number, sign: 1 | -1): number => {
    const partner = (acc as { intercompanyPartnerId?: unknown }).intercompanyPartnerId;
    if (partner) return inTheGroupNow(String(partner)) ? balance : 0;
    return balance - sign * withOutsiders.reduce((sum, tx) => sum + (tx.lines || []).filter(l => l.accountId === acc.id).reduce((s, l) => s + lineAmount(l, tx, home), 0), 0);
  };
  const inventoryOnHand = accounts.filter(isInventoryAccount).reduce((sum, a) => sum + (bs.assets[a.id] || 0), 0);
  const openingBs = excluded ? emptyBs : computeBalanceSheet(accounts, transactions, addDaysYMD(startDate, -1), undefined, home);
  const inventoryOpening = accounts.filter(isInventoryAccount).reduce((sum, a) => sum + (openingBs.assets[a.id] || 0), 0);
  return {
    workspaceId,
    name: String(ws.name || workspaceId),
    currency: home,
    income: pl.income.total,
    cogs: pl.cogs.total,
    grossProfit: pl.grossProfit,
    expense: pl.expense.total,
    netIncome: pl.netIncome,
    totalAssets: bs.totalAssets,
    totalLiabilities: bs.totalLiabilities,
    totalEquity: bs.totalEquity + bs.netIncome,
    isBalanced: bs.isBalanced,
    equityAccounts: bs.totalEquity,
    equityWhenBought: then ? then.totalEquity + then.netIncome : null,
    profitSinceBought,
    earlierProfit: bs.netIncome - pl.netIncome,
    intercompany,
    withinGroup: { income: within.income.total, cogs: within.cogs.total, expense: within.expense.total },
    assetBalances: Object.fromEntries(accounts.filter(a => a.type === 'asset').map(a => [a.id, bs.assets[a.id] || 0])),
    chart: accounts.map(a => ({ id: a.id, name: a.name, code: a.code })),
    sections: {
      income: Object.fromEntries(Object.entries(pl.income.accounts).map(([id, a]) => [id, a.balance])),
      cogs: Object.fromEntries(Object.entries(pl.cogs.accounts).map(([id, a]) => [id, a.balance])),
      expense: Object.fromEntries(Object.entries(pl.expense.accounts).map(([id, a]) => [id, a.balance])),
      asset: bs.assets, liability: bs.liabilities, equity: bs.equity,
    },
    owedBy: accounts.filter(a => a.type === 'asset' && isIntercompanyAccount(a)).reduce((s, a) => s + withinTheGroup(a, bs.assets[a.id] || 0, 1), 0),
    owedTo: accounts.filter(a => a.type === 'liability' && isIntercompanyAccount(a)).reduce((s, a) => s + withinTheGroup(a, bs.liabilities[a.id] || 0, -1), 0),
    icSales, icPurchases, inventoryOnHand, inventoryOpening,
  };
}

const ratesProblem = (currency: string, r: TranslationRates | undefined) =>
  !r || ![r.closing, r.average, r.historical].every(x => Number.isFinite(x) && x > 0)
    ? `Enter the closing, average and historical rates for ${currency} (1 ${currency} in the reporting currency)`
    : null;

export function translate(
  m: GroupFigures & { equityAccounts: number; earlierProfit: number },
  r: TranslationRates | null,
  from?: string,
  to?: string,
): GroupFigures & { cta: number } {
  const at = (cents: number, rate: number) => convertMinorUnits(cents, rate, from, to);
  if (!r) return { income: m.income, cogs: m.cogs, grossProfit: m.grossProfit, expense: m.expense, netIncome: m.netIncome, totalAssets: m.totalAssets, totalLiabilities: m.totalLiabilities, totalEquity: m.totalEquity, cta: 0 };
  const income = at(m.income, r.average);
  const cogs = at(m.cogs, r.average);
  const expense = at(m.expense, r.average);
  const netIncome = income - cogs - expense; // the column adds up, whatever each line was rounded to
  const totalAssets = at(m.totalAssets, r.closing);
  const totalLiabilities = at(m.totalLiabilities, r.closing);
  const equity = at(m.equityAccounts + m.earlierProfit, r.historical) + netIncome;
  const cta = totalAssets - totalLiabilities - equity;
  return { income, cogs, grossProfit: income - cogs, expense, netIncome, totalAssets, totalLiabilities, totalEquity: equity + cta, cta };
}

export async function groupSummary(db: Firestore, input: { uid: string; groupId: string; startDate: string; endDate: string; reportCurrency?: string; rates?: Record<string, TranslationRates>; detail?: 'accounts' }): Promise<GroupSummary> {
  if (input.startDate > input.endDate) throw new GroupReportError(400, 'The period starts after it ends');
  const readable = await resolveReadableGroup(db, input.uid, input.groupId);
  if (!readable) throw new GroupReportError(404, 'Group not found');
  const { group, open, ids, shown, self } = readable;
  const structure = {
    parentId: typeof group.parentId === 'string' ? group.parentId : undefined,
    ownership: (group.ownership || {}) as Record<string, number>,
    investments: (group.investments || {}) as Record<string, string>,
    acquired: (group.acquired || {}) as Record<string, string>,
  };
  if (structure.parentId && shown.length < ids.length) {
    const n = ids.length - shown.length;
    throw new GroupReportError(403, `This group adds up its companies under a parent, and ${n} of them ${n === 1 ? 'is' : 'are'} not open to you: ask for access, or take ${n === 1 ? 'it' : 'them'} out of the group`);
  }
  const associate = (id: string) => Boolean(structure.parentId) && id !== structure.parentId && isAssociate(structure, id);
  const inTotal = new Set(shown.filter(id => !associate(id)));
  const read: ReadMember[] = [];
  const joinedOn: Record<string, string> = {};
  for (const id of shown) if (structure.parentId && structure.investments[id] && structure.acquired[id]) joinedOn[id] = structure.acquired[id];
  for (const id of shown) read.push(await memberFigures(db, id, input.startDate, input.endDate, inTotal, joinedOn[id], joinedOn));
  const added = read.filter(m => inTotal.has(m.workspaceId));
  const reportCurrency = input.reportCurrency;
  if (reportCurrency) {
    for (const currency of new Set(read.map(m => m.currency).filter(c => c !== reportCurrency))) {
      const problem = ratesProblem(currency, input.rates?.[currency]);
      if (problem) throw new GroupReportError(400, problem);
    }
  }
  const intercompany = matchIntercompany(read.map(m => ({ workspaceId: m.workspaceId, name: m.name, currency: m.currency, entries: m.intercompany })), open, input.startDate, input.endDate);
  const members: GroupMember[] = read.map(({ equityWhenBought: _bought, profitSinceBought: _since, earlierProfit, equityAccounts, intercompany: _entries, owedBy: _by, owedTo: _to, withinGroup: _within, assetBalances: _balances, chart: _chart, sections: _sections, icSales: _icSales, icPurchases: _icPurchases, inventoryOnHand: _onHand, inventoryOpening: _opening, ...rest }) => {
    const m = { ...rest, share: shareOf(structure, rest.workspaceId), ...(associate(rest.workspaceId) ? { associate: true } : {}) };
    if (!reportCurrency) return m;
    const rates = m.currency === reportCurrency ? null : input.rates![m.currency];
    return { ...m, translated: { ...translate({ ...m, earlierProfit, equityAccounts }, rates, m.currency, reportCurrency || m.currency), rates } };
  });
  const currencies = new Set(members.map(m => m.currency));
  const toReport = (m: ReadMember, cents: number, kind: 'closing' | 'average' | 'historical'): number => {
    if (!reportCurrency || m.currency === reportCurrency) return cents;
    const rates = input.rates![m.currency];
    return convertMinorUnits(cents, kind === 'closing' ? rates.closing : kind === 'average' ? rates.average : rates.historical, m.currency, reportCurrency);
  };
  const owedBy = added.reduce((s, m) => s + toReport(m, m.owedBy, 'closing'), 0);
  const owedTo = added.reduce((s, m) => s + toReport(m, m.owedTo, 'closing'), 0);
  const within = (f: 'income' | 'cogs' | 'expense') => added.reduce((s, m) => s + toReport(m, m.withinGroup[f], 'average'), 0);
  const [income, cogs, expense] = [within('income'), within('cogs'), within('expense')];
  const byWorkspace = new Map(added.map(m => [m.workspaceId, m]));
  const startDay = input.startDate;
  const unrealizedAt = (through: 'opening' | 'closing') => {
    let total = 0;
    for (const buyer of added) {
      // in force at the end of that day: made by then and not undone by then (the figures end on the last day)
      const by = through === 'closing' ? (day: string) => Boolean(day) : (day: string) => day < startDay;
      const counts = (x: { date: string; undoneOn?: string }) => by(x.date) && !(x.undoneOn && by(x.undoneOn));
      const bought = buyer.icPurchases.filter(p => byWorkspace.has(p.seller) && counts(p))
        .reduce((sum, p) => sum + toReport(buyer, p.inventoryCents, 'closing'), 0);
      if (bought <= 0) continue;
      const onHand = toReport(buyer, through === 'closing' ? buyer.inventoryOnHand : buyer.inventoryOpening, 'closing');
      const held = Math.min(1, Math.max(0, onHand) / bought);
      const inventoryOf = new Map(buyer.icPurchases.filter(counts).map(p => [p.id, p.inventoryCents]));
      const profit = added.reduce((sum, seller) => sum + seller.icSales
        .filter(x => x.buyer === buyer.workspaceId && counts(x) && (inventoryOf.get(x.pairId) || 0) > 0)
        .reduce((ss, x) => {
          const inventoryReport = toReport(buyer, inventoryOf.get(x.pairId) || 0, 'average');
          const incomeReport = toReport(seller, x.incomeCents, 'average');
          const goodsPart = incomeReport > 0 ? Math.min(1, inventoryReport / incomeReport) : 0;
          return ss + toReport(seller, Math.round((x.incomeCents - x.costCents()) * goodsPart), 'average');
        }, 0), 0);
      total += Math.round(profit * held);
    }
    return total;
  };
  // the end first: the sales that stand then take their cost entries before those undone in the period
  const unrealizedProfit = unrealizedAt('closing');
  const unrealizedChange = unrealizedProfit - unrealizedAt('opening');
  const goodsBought = added.reduce((sum, buyer) => sum + buyer.icPurchases
    .filter(p => byWorkspace.has(p.seller))
    .reduce((ss, p) => ss + (Number(p.date >= startDay) - Number(Boolean(p.undoneOn && p.undoneOn >= startDay))) * toReport(buyer, p.inventoryCents, 'average'), 0), 0);
  const icCogsToEliminate = goodsBought - unrealizedChange;
  const parentRead = read.find(m => m.workspaceId === structure.parentId);
  let investment = 0;
  let goodwill = 0;
  let belowBookValue = 0;
  let anyBought = false;
  if (parentRead) {
    const accounts = new Map<string, ReadMember[]>();
    for (const [memberId, accountId] of Object.entries(structure.investments)) {
      const member = read.find(m => m.workspaceId === memberId);
      if (!member || associate(memberId)) continue;
      if (!(accountId in parentRead.assetBalances)) {
        throw new GroupReportError(400, `The investment account chosen for ${member.name} is not an asset account of ${parentRead.name} any more: choose it again in Settings → Groups of books`);
      }
      accounts.set(accountId, [...(accounts.get(accountId) || []), member]);
    }
    for (const [accountId, held] of accounts) {
      const paid = toReport(parentRead, parentRead.assetBalances[accountId], 'closing');
      investment += paid;
      if (!held.every(m => m.equityWhenBought !== null)) continue;
      anyBought = true;
      const bookValue = held.reduce((s, m) => s + Math.round(toReport(m, m.equityWhenBought!, 'historical') * shareOf(structure, m.workspaceId) / 100), 0);
      if (paid > bookValue) goodwill += paid - bookValue; else belowBookValue += bookValue - paid;
    }
  }
  const eliminated: Eliminated = {
    assets: owedBy, liabilities: owedTo, difference: owedBy - owedTo, income, cogs: cogs + icCogsToEliminate, expense, profitDifference: income - cogs - icCogsToEliminate - expense, investment,
    ...(anyBought ? { goodwill, belowBookValue } : {}),
    ...(unrealizedProfit ? { unrealizedProfit } : {}),
  };
  const sum = (all: Array<GroupFigures & { cta: number }>, currency: string) => {
    const figures = all.filter((_, i) => !members[i].associate);
    const t = Object.fromEntries([...FIGURES, 'cta' as const].map(f => [f, figures.reduce((s, x) => s + x[f], 0)])) as unknown as GroupFigures & { cta: number };
    const others = (f: 'totalEquity' | 'netIncome') => all.reduce((s, x, i) => s + (members[i].associate ? 0 : Math.round(x[f] * (100 - members[i].share) / 100)), 0);
    const otherOwners = structure.parentId ? { otherOwners: { equity: others('totalEquity'), netIncome: others('netIncome') } } : {};
    let associates: Associates | null = null;
    read.forEach((m, i) => {
      if (!members[i].associate || m.equityWhenBought === null) return;
      const share = members[i].share / 100;
      associates = associates || { profit: 0, equity: 0 };
      associates.profit += Math.round(toReport(m, m.profitSinceBought, 'average') * share);
      associates.equity += Math.round((all[i].totalEquity - toReport(m, m.equityWhenBought, 'historical')) * share);
    });
    const picked = (associates || { profit: 0, equity: 0 }) as Associates;
    return {
      currency, ...t, income: t.income - income, cogs: t.cogs - cogs - icCogsToEliminate, grossProfit: t.grossProfit - income + cogs + icCogsToEliminate, expense: t.expense - expense,
      netIncome: t.netIncome + picked.profit - unrealizedChange - eliminated.profitDifference,
      ...(unrealizedChange ? { unrealizedProfitChange: unrealizedChange } : {}),
      totalAssets: t.totalAssets - owedBy - investment + goodwill + picked.equity - unrealizedProfit, totalLiabilities: t.totalLiabilities - owedTo,
      totalEquity: t.totalEquity - eliminated.difference - investment + goodwill + picked.equity - unrealizedProfit, eliminated, ...otherOwners, ...(associates ? { associates: picked } : {}),
    };
  };
  const total = members.length === 0 ? null
    : reportCurrency ? sum(members.map(m => m.translated!), reportCurrency)
      : currencies.size === 1 ? sum(members.map(m => ({ ...m, cta: 0 })), members[0].currency) : null;
  const parent = members.find(m => m.workspaceId === structure.parentId);
  let accountLines: GroupAccountLine[] | undefined;
  if (input.detail === 'accounts' && total) {
    accountLines = groupAccountLines(read.flatMap((m, i) => {
      if (members[i].associate) return [];
      const r = reportCurrency && m.currency !== reportCurrency ? input.rates![m.currency] : null;
      const rate = (section: LineSection) => (!r ? 1 : minorUnitRate(
        section === 'asset' || section === 'liability' ? r.closing : section === 'equity' ? r.historical : r.average,
        m.currency, reportCurrency,
      ));
      const translated = members[i].translated;
      const equityLines = Object.values(m.sections.equity).reduce((sum, cents) => sum + Math.round(cents * rate('equity')), 0);
      const cta = translated?.cta || 0;
      const totalEquity = translated ? translated.totalEquity : m.totalEquity;
      return [{ workspaceId: m.workspaceId, accounts: m.chart, sections: m.sections, rate, extraEquity: { profit: totalEquity - cta - equityLines, cta } }];
    }), (group.lineMerges && typeof group.lineMerges === 'object' ? group.lineMerges : {}) as Record<string, string>);
  }
  return {
    group: { id: input.groupId, name: String(group.name || '') }, startDate: input.startDate, endDate: input.endDate, members, total,
    parent: parent ? { workspaceId: parent.workspaceId, name: parent.name } : null, notIncluded: ids.length - shown.length, intercompany,
    ...(accountLines ? {
      accountLines,
      lineMerges: { canCombine: !self && group.ownerUid === input.uid, merges: (group.lineMerges && typeof group.lineMerges === 'object' ? group.lineMerges : {}) as Record<string, string> },
    } : {}),
  };
}

export interface GroupExplanationMemberLine {
  key: string;
  transactionId: string | null;
  lineIndex: number;
  date: string;
  description: string;
  accountId: string;
  accountName: string;
  amountCents: number;
  document: { type: 'invoice' | 'bill' | 'transaction'; id: string } | null;
}

export interface GroupExplanationCheck {
  name: string;
  contributionCents: number;
  eliminationCents: number;
  reportedCents: number;
  differenceCents: number;
  reconciled: boolean;
}

export interface GroupExplanationMember {
  workspaceId: string;
  name: string;
  currency: string;
  includedInTotal: boolean;
  sharePercent: number;
  figures: GroupFigures;
  translated?: GroupFigures & { cta: number; rates: TranslationRates | null };
  source: {
    accountIds: string[];
    lines: GroupExplanationMemberLine[];
    totalSignedCents: number;
    checks: Array<{ kind: 'income' | 'cogs' | 'expense'; complete: boolean; reportCents: number | null; sourceCents: number; differenceCents: number | null; reconciled: boolean }>;
    reconciled: boolean | null;
  };
}

export interface GroupExplanation {
  group: { id: string; name: string };
  startDate: string;
  endDate: string;
  currency: string | null;
  basis: 'accrual';
  completeCoverage: boolean;
  conclusionWithheld: boolean;
  missingMembers: number;
  note: string | null;
  members: GroupExplanationMember[];
  reconciliation: {
    contributions: GroupFigures;
    eliminations: Eliminated | null;
    reported: (GroupFigures & { cta: number; eliminated: Eliminated; associates?: Associates }) | null;
    checks: GroupExplanationCheck[];
    reconciled: boolean;
  };
  sourceReport: {
    groupSummary: GroupSummary;
    independentOfBulkManifests: true;
  };
}

export async function groupExplanation(db: Firestore, input: {
  uid: string; groupId: string; startDate: string; endDate: string;
  reportCurrency?: string; rates?: Record<string, TranslationRates>; accountIds?: string[];
}): Promise<GroupExplanation> {
  const readable = await resolveReadableGroup(db, input.uid, input.groupId);
  if (!readable) throw new GroupReportError(404, 'Group not found');
  const summary = await groupSummary(db, input);
  const { shown } = readable;
  const members: GroupExplanationMember[] = [];
  for (const member of summary.members) {
    if (!shown.includes(member.workspaceId)) continue;
    const accounts = (await db.collection('chartAccounts').where('workspaceId', '==', member.workspaceId).get()).docs
      .map(d => ({ ...d.data(), id: d.id }) as ChartAccount);
    const acquired = readable.group.acquired && typeof readable.group.acquired === 'object'
      ? (readable.group.acquired as Record<string, unknown>)[member.workspaceId] : undefined;
    const acquiredOn = acquired ? String(acquired).slice(0, 10) : undefined;
    const boughtAfterEnd = Boolean(acquiredOn) && acquiredOn! > input.endDate;
    const sourceStart = boughtAfterEnd ? null : (acquiredOn && acquiredOn >= input.startDate ? addDaysYMD(acquiredOn, 1) : input.startDate);
    const transactions = sourceStart === null ? [] : (await db.collection('transactions')
      .where('workspaceId', '==', member.workspaceId).where('date', '>=', sourceStart).where('date', '<=', input.endDate).get()).docs
      .map(d => ({ ...d.data(), id: d.id }) as Transaction)
      .filter(tx => isPostable(tx) && String(tx.date || '').slice(0, 10) <= input.endDate && String(tx.date || '').slice(0, 10) >= sourceStart);
    const pnlAccounts = accounts.filter(acc => ['income', 'revenue', 'other_income', 'cost_of_goods', 'expense'].includes(String(acc.type))
      || acc.category === 'COGS' || acc.category === 'Direct Costs');
    const allowed = new Set(pnlAccounts.map(acc => acc.id));
    const requested = input.accountIds ? [...new Set(input.accountIds)].filter(id => allowed.has(id)) : [...allowed];
    const byId = new Map(accounts.map(acc => [acc.id, acc]));
    const explanation = explainFigure(accounts, transactions, {
      accountIds: requested, ...(sourceStart ? { startDate: sourceStart } : {}), endDate: input.endDate, homeCurrency: member.currency,
    });
    const lines: GroupExplanationMemberLine[] = explanation.lines.map((line) => {
      const keyPosition = Number(line.key.split(':')[1]);
      const lineIndex = Number.isInteger(keyPosition) ? keyPosition : 0;
      return {
        key: line.key, transactionId: line.transactionId, lineIndex, date: line.date,
        description: line.description, accountId: line.accountId, accountName: line.accountName,
        amountCents: line.amountCents, document: line.document,
      };
    });
    const kindOf = (accountId: string): 'income' | 'cogs' | 'expense' | null => {
      const acc = byId.get(accountId);
      if (!acc) return null;
      if (['income', 'revenue', 'other_income'].includes(String(acc.type))) return 'income';
      if (isCostOfGoods(acc)) return 'cogs';
      if (acc.type === 'expense') return 'expense';
      return null;
    };
    const allOfKind = (kind: 'income' | 'cogs' | 'expense') => pnlAccounts.filter(acc => kindOf(acc.id) === kind).map(acc => acc.id);
    const requestedSet = new Set(requested);
    const checks: GroupExplanationMember['source']['checks'] = (['income', 'cogs', 'expense'] as const).map(kind => {
      const ids = allOfKind(kind);
      const complete = ids.length === 0 || ids.every(id => requestedSet.has(id));
      const sourceCents = lines.reduce((sum, line) => kindOf(line.accountId) !== kind ? sum
        : sum + (kind === 'income' ? -line.amountCents : line.amountCents), 0);
      const reportCents = kind === 'income' ? member.income : kind === 'cogs' ? member.cogs : member.expense;
      const differenceCents = complete ? reportCents - sourceCents : null;
      return { kind, complete, reportCents: complete ? reportCents : null, sourceCents, differenceCents,
        reconciled: complete ? differenceCents === 0 : false };
    });
    const allKindsComplete = (['income', 'cogs', 'expense'] as const).every(kind => allOfKind(kind).length === 0 || checks.find(c => c.kind === kind)?.complete);
    const sourceReconciled = allKindsComplete ? checks.every(check => check.reconciled) : null;
    members.push({
      workspaceId: member.workspaceId, name: member.name, currency: member.currency,
      includedInTotal: !member.associate, sharePercent: member.share,
      figures: { income: member.income, cogs: member.cogs, grossProfit: member.grossProfit, expense: member.expense,
        netIncome: member.netIncome, totalAssets: member.totalAssets, totalLiabilities: member.totalLiabilities, totalEquity: member.totalEquity },
      ...(member.translated ? { translated: member.translated } : {}),
      source: { accountIds: requested, lines, totalSignedCents: explanation.totalCents, checks, reconciled: sourceReconciled },
    });
  }
  const included = members.filter(member => member.includedInTotal);
  const chosen = (member: GroupExplanationMember) => member.translated ?? member.figures;
  const contribution = (field: keyof GroupFigures) => included.reduce((sum, member) => sum + chosen(member)[field], 0);
  const contributions: GroupFigures = {
    income: contribution('income'), cogs: contribution('cogs'), grossProfit: contribution('grossProfit'),
    expense: contribution('expense'), netIncome: contribution('netIncome'), totalAssets: contribution('totalAssets'),
    totalLiabilities: contribution('totalLiabilities'), totalEquity: contribution('totalEquity'),
  };
  const total = summary.total;
  const elim = total?.eliminated ?? null;
  const check = (name: string, contributionCents: number, eliminationCents: number, reportedCents: number): GroupExplanationCheck => {
    const differenceCents = reportedCents - (contributionCents - eliminationCents);
    return { name, contributionCents, eliminationCents, reportedCents, differenceCents, reconciled: differenceCents === 0 };
  };
  const checks: GroupExplanationCheck[] = total && elim ? [
    check('income', contributions.income, elim.income, total.income),
    check('cogs', contributions.cogs, elim.cogs, total.cogs),
    check('expense', contributions.expense, elim.expense, total.expense),
    check('grossProfit', contributions.grossProfit, elim.income - elim.cogs, total.grossProfit),
    check('netIncome', contributions.netIncome + (total.associates?.profit || 0), (total.unrealizedProfitChange || 0) + elim.profitDifference, total.netIncome),
  ] : [];
  const totalReconciled = Boolean(total) && checks.length > 0 && checks.every(row => row.reconciled);
  const completeCoverage = summary.notIncluded === 0;
  const conclusionWithheld = !completeCoverage || !totalReconciled || members.some(member => member.source.reconciled === false);
  const note = !completeCoverage
    ? `This group explains only the ${members.length} of ${members.length + summary.notIncluded} companies you can open. A complete-group conclusion is withheld; the other companies are not named and no amounts are shown for them.`
    : !total
      ? 'This group has books in more than one currency and no reporting currency was given, so no group total or conclusion is shown.'
      : conclusionWithheld
        ? 'The report total and the source lines do not tie exactly. The discrepancy is shown and the explanation is withheld.'
        : 'Each group figure ties to the authorized member reports and their source lines.';
  return {
    group: summary.group, startDate: input.startDate, endDate: input.endDate, currency: total?.currency ?? null,
    basis: 'accrual', completeCoverage, conclusionWithheld, missingMembers: summary.notIncluded, note, members,
    reconciliation: {
      contributions, eliminations: elim, reported: total ? { ...total } : null, checks, reconciled: totalReconciled,
    },
    sourceReport: { groupSummary: summary, independentOfBulkManifests: true },
  };
}
