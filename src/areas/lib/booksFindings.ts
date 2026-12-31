import type { ChartAccount, DimensionNode, Project, Transaction } from '../types';
import { shellWords } from '../locales/areas/shell-words';
import { addMonthsYMD } from './calendarDate';
import { labelValueReader, lineLabelShares, UNLABELLED } from './labelShares';
import { valuesWithProjects } from '../areas/reports/domain/labelTitles';
import { takenBackEntries } from '../areas/reports/domain/partyOfEntry';
import { formatMoney } from './moneyFormat';
import { percentOf } from './percentBar';
import { holdsMoney } from './accountUtils';
import { baseAbsoluteTotal, isExpenseAccount, isPostable, isRevenueAccount, lineAmount, transactionDate } from './txFilters';

interface BooksInput {
  transactions: readonly Transaction[];
  accounts: readonly ChartAccount[];
  projects?: readonly Project[];
  /** the saved values of the books' labels: a project is also known by its other names */
  nodes?: readonly DimensionNode[];
  /** who an entry is with; the payee written on it when not given */
  whoOf?: (tx: Transaction) => string;
  currency: string;
  today: string;
}

/**
 * What stands out in the books, each line a fact the entries show: this year's costs against last year's, how long
 * the cash lasts at this pace, an unusually large payment, a project near its budget, entries that look entered
 * twice, one account that holds most of the costs. No estimates, no scores: what the books cannot show is not said.
 */
export function booksFindings({ transactions, accounts, projects = [], nodes = [], whoOf, currency, today }: BooksInput): string[] {
  const say = shellWords.t;
  const money = (cents: number) => formatMoney(Math.round(cents), currency);
  const accountOf = new Map(accounts.map(a => [a.id, a]));
  const posted = transactions.filter(t => isPostable(t) && transactionDate(t) <= today)
    .sort((a, b) => transactionDate(a).localeCompare(transactionDate(b)));
  if (posted.length === 0) return [];
  const findings: string[] = [];

  const yearAgo = addMonthsYMD(today, -12);
  const twoYearsAgo = addMonthsYMD(today, -24);
  const now = { income: 0, costs: 0 };
  let costsBefore = 0;
  const costsByAccount = new Map<string, number>();
  const spentByProject = new Map<string, number>(), projectOf = labelValueReader('project', valuesWithProjects(nodes, projects));
  for (const tx of posted) {
    const date = transactionDate(tx);
    for (const line of tx.lines || []) {
      const account = accountOf.get(line.accountId);
      const cents = lineAmount(line, tx, currency);
      if (isExpenseAccount(account)) {
        // a line shared between projects gives each its part
        for (const { value, line: part } of lineLabelShares(line, tx, 'project', currency)) {
          const project = value === UNLABELLED ? '' : projectOf(value);
          if (project) spentByProject.set(project, (spentByProject.get(project) || 0) + lineAmount(part, tx, currency));
        }
        if (date > yearAgo) {
          now.costs += cents;
          costsByAccount.set(line.accountId, (costsByAccount.get(line.accountId) || 0) + cents);
        } else if (date > twoYearsAgo) costsBefore += cents;
      } else if (isRevenueAccount(account) && date > yearAgo) now.income -= cents;
    }
  }

  // a year to compare with: only when the books reach back over all of it
  const firstDay = transactionDate(posted[0]);
  if (firstDay <= twoYearsAgo && costsBefore > 0 && now.costs > costsBefore * 1.15) {
    findings.push(say('booksFindings.costsUp', { percent: Math.round(percentOf(now.costs - costsBefore, costsBefore)), amount: money(now.costs), before: money(costsBefore) }));
  }

  const loss = now.costs - now.income;
  if (loss > 0) {
    const day = (d: string) => Date.parse(d) / 86_400_000;
    const months = Math.max(1, (day(today) - day(firstDay > yearAgo ? firstDay : yearAgo)) / 30.4375);
    const cash = accounts.filter(holdsMoney).reduce((sum, a) => sum + (a.balanceCents || 0), 0);
    const left = cash / (loss / months);
    findings.push(cash > 0 && left < 12
      ? say('booksFindings.cashLasts', { months: left.toFixed(1), cash: money(cash), loss: money(loss / months) })
      : say('booksFindings.costsOverIncome', { amount: money(loss) }));
  }

  for (const project of projects) {
    if (project.status !== 'active' || !(project.budgetCents > 0)) continue;
    // a line may name the project by its id or by any of its names: all are one value
    const spent = spentByProject.get(projectOf(project.id)) || 0;
    if (spent > project.budgetCents * 0.9) findings.push(say('booksFindings.projectNearBudget', { name: project.name, spent: money(spent), budget: money(project.budgetCents) }));
  }

  const byPayee = new Map<string, Transaction[]>();
  const alike = new Map<string, Transaction[]>();
  const takenBack = takenBackEntries(posted);
  for (const tx of posted) {
    if (takenBack.has(tx.id)) continue;
    const cost = (tx.lines || []).some(l => isExpenseAccount(accountOf.get(l.accountId)) && lineAmount(l, tx, currency) > 0);
    const payee = (whoOf?.(tx) || tx.payee || '').trim();
    if (cost && payee) byPayee.set(payee, [...(byPayee.get(payee) || []), tx]);
    const key = JSON.stringify([transactionDate(tx), baseAbsoluteTotal(tx, currency), payee || '', (tx.description || '').trim().toLowerCase()]);
    alike.set(key, [...(alike.get(key) || []), tx]);
  }
  for (const [payee, payments] of byPayee) {
    const last = payments[payments.length - 1];
    if (payments.length < 4 || transactionDate(last) <= addMonthsYMD(today, -3)) continue;
    const usual = payments.slice(0, -1).reduce((sum, t) => sum + baseAbsoluteTotal(t, currency), 0) / (payments.length - 1);
    const amount = baseAbsoluteTotal(last, currency);
    if (amount > usual * 1.8) findings.push(say('booksFindings.largePayment', { payee, amount: money(amount), date: transactionDate(last), usual: money(usual) }));
  }
  const twice = [...alike.values()].filter(set => set.length > 1);
  if (twice.length > 0) {
    const [first] = twice[0];
    findings.push(say('booksFindings.enteredTwice', { count: twice.length, example: whoOf?.(first) || first.payee || first.description || first.id, date: transactionDate(first) }));
  }

  const [top] = [...costsByAccount].sort((a, b) => b[1] - a[1]);
  if (top && costsByAccount.size > 2 && top[1] > now.costs * 0.45) {
    findings.push(say('booksFindings.oneAccount', { name: accountOf.get(top[0])?.name || top[0], percent: Math.round(percentOf(top[1], now.costs)) }));
  }
  return findings;
}
