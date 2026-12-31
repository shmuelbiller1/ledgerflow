/**
 * EU-B6: a typed entry ("paid $40 gas #maui @Shell") that cannot post to the wrong place. The account comes from the
 * workspace's bank rules (the same `suggestFromRules` the bank feed runs), else from the payee's history (every earlier
 * entry to one account); when neither says, the plan asks instead of guessing. `#label` picks a label value by its
 * code or description, `@vendor` names the payee. The preview is in the workspace's currency and must be confirmed.
 *
 * The money side gets the same care (review of EU-B6, lane B): it is never simply "the first bank account". With
 * one bank/cash account that is the one; with more, the account the person chose, an account the text names
 * ("chase", "card", "cash"), or the account the payee's earlier entries all used; otherwise the plan asks. A
 * word that names a kind of account the books do not have ("card" with no card account) asks too.
 */
import { chosenKind } from '../areas/accounting/domain/accountKind';
import { typedAmountText } from './currencySign';
import type { AutoRule, ChartAccount, DimensionNode, Transaction } from '../types';
import { suggestFromRules } from '../areas/banking/domain/bankRules';
import { evaluateCalibratedAutoPost } from './practiceAutomation';
import { isIncomeAccount, resolveAccountRole } from './accountUtils';
import { isPostable } from './txFilters';
import { shellWords } from '../locales/areas/shell-words';
import { appShared } from '../locales/areas/app-shared';

export interface TypedEntryPlan {
  /** what to ask before anything can post; empty when ready */
  question: string;
  accountId?: string;
  accountName?: string;
  /** where the account came from, in words */
  because?: string;
  cashAccountId?: string;
  cashAccountName?: string;
  /** where the money account came from, in words ("the only bank account", "named in the text", …) */
  cashBecause?: string;
  /** the accounts money can come from or go into, for the chooser when the plan asks */
  moneyAccounts: Array<{ id: string; name: string; code?: string }>;
  labels: Record<string, string>;
  /** `#words` that matched no label value (said, never dropped silently) */
  unknownLabels: string[];
  payee?: string;
  description: string;
  amountCents: number;
  isExpense: boolean;
  /** "Fuel · Property: Maui house · ₪40.00 from Bank" */
  preview: string;
}

/** `#maui` and `@Shell` out of the typed text; the rest is the description. */
export function splitTyped(text: string): { rest: string; tags: string[]; payee?: string } {
  const tags = [...text.matchAll(/(?:^|\s)#([\p{L}\p{N}_-]+)/gu)].map(m => m[1]);
  const at = /(?:^|\s)@([\p{L}\p{N}_&.'-]+(?:\s+[\p{Lu}][\p{L}\p{N}_&.'-]*)*)/u.exec(text);
  const rest = text.replace(/(?:^|\s)#[\p{L}\p{N}_-]+/gu, ' ').replace(/(?:^|\s)@[\p{L}\p{N}_&.'-]+(?:\s+[\p{Lu}][\p{L}\p{N}_&.'-]*)*/u, ' ').replace(/\s+/g, ' ').trim();
  return { rest, tags, payee: at?.[1] };
}

/**
 * Whether an account can take a typed entry: an expense or cost-of-goods account for money out, an income
 * account for money in. Income is saved as 'income' or 'revenue' (spreadsheet imports), so both count
 * (`isIncomeAccount`, Codex on #1137). The choosers and the plan use this one rule.
 */
export function fitsTypedEntry(account: ChartAccount | undefined, isExpense: boolean): boolean {
  if (!account) return false;
  return isExpense ? ['expense', 'cost_of_goods'].includes(String(account.type).toLowerCase()) : isIncomeAccount(account);
}

export function planTypedEntry(input: {
  text: string;
  amountCents: number;
  isExpense: boolean;
  description: string;
  parsedPayee?: string;
  accounts: readonly ChartAccount[];
  rules: readonly AutoRule[];
  history: readonly Transaction[];
  nodes: readonly DimensionNode[];
  labelNames: Readonly<Record<string, string>>;
  format: (cents: number) => string;
  /** the books' currency, for the example amount in the question */
  currency: string;
  /** the account the person chose when asked */
  chosenAccountId?: string;
  /** the bank, cash or card account the person chose when asked */
  chosenMoneyAccountId?: string;
  /** the entry's date (YYYY-MM-DD): a bank rule limited to dates is checked against it (Codex on #1137) */
  date?: string;
  /**
   * The browser holds only part of the entries (the 20,000 cap, or closed years left to the server:
   * `truncatedCollections.transactions`). Agreement among the loaded entries proves nothing then, so the
   * payee's history chooses neither account, and the question says why (Codex on #1137).
   */
  historyIncomplete?: boolean;
}): TypedEntryPlan {
  const { text, amountCents, isExpense, accounts, rules, nodes, labelNames, format, chosenAccountId, chosenMoneyAccountId } = input;
  const history = input.historyIncomplete ? [] : input.history;
  const partly = input.historyIncomplete ? ` ${shellWords.t('typedEntryPlan.notEveryEarlierEntryLoaded')}` : '';
  const split = splitTyped(text);
  const payee = split.payee || input.parsedPayee;
  const description = input.description.replace(/(?:^|\s)[#@]\S+/g, ' ').replace(/\s+/g, ' ').trim() || payee || 'Typed entry';
  // an archived or switched-off account is never chosen (MagicEntry kept the isActive rule; now both doors do)
  const live = (a?: ChartAccount) => (a && !a.isArchived && !a.archived && a.isActive !== false ? a : undefined);
  const fits = (a?: ChartAccount) => fitsTypedEntry(a, isExpense);

  const labels: Record<string, string> = {};
  const unknownLabels: string[] = [];
  for (const tag of split.tags) {
    const t = tag.toLowerCase();
    const node = nodes.find(n => n.status !== 'archived' && (n.id.toLowerCase() === t || n.description.toLowerCase() === t || n.description.toLowerCase().replace(/\s+/g, '') === t || n.description.toLowerCase().split(/\s+/)[0] === t));
    if (node) labels[node.dimensionId] = node.id; else unknownLabels.push(tag);
  }

  let account: ChartAccount | undefined;
  let because: string | undefined;
  // a choice made for the other direction (an expense account, then the entry switched to income) is not used
  const chosen = live(accounts.find(a => a.id === chosenAccountId));
  if (chosen && fits(chosen)) { account = chosen; because = shellWords.t('typedEntryPlan.chosenYou'); }
  if (!account && rules.length) {
    const ruled = suggestFromRules([...rules], { description, payee, amountCents, date: input.date || '' }, { accounts: [...accounts], nodes });
    const ruleAccount = live(accounts.find(a => a.id === ruled?.accountId));
    if (ruled && fits(ruleAccount)) {
      account = ruleAccount;
      const rule = rules.find(r => r.id === ruled.ruleIds[0]);
      const ruleName = rule?.name || rule?.condition.descriptionContains;
      because = ruleName ? shellWords.t('reviewReason.rule2', { name: ruleName }) : shellWords.t('typedEntryPlan.savedRule');
      for (const [k, v] of Object.entries(ruled.dimensions)) if (!(k in labels)) labels[k] = v;
    }
  }
  if (!account) {
    const posted = history.filter(t => isPostable(t));
    const cal = evaluateCalibratedAutoPost({ payee, description }, posted, { accounts });
    const histAccount = live(accounts.find(a => a.id === cal.suggestedAccountId));
    if (cal.sampleSize >= 2 && cal.unchangedCount === cal.sampleSize && fits(histAccount)) {
      account = histAccount;
      because = shellWords.t('typedEntryPlan.sameAsLastTimes', { sampleSize: cal.sampleSize });
    }
  }
  const money = chooseMoneyAccount({ text, isExpense, accounts, history, payee, description, chosenMoneyAccountId, live });
  const cash = money.account;
  const labelText = Object.entries(labels).map(([k, v]) => `${labelNames[k] || k}: ${nodes.find(n => n.dimensionId === k && n.id === v)?.description || v}`);
  const question = !amountCents ? shellWords.t('typedEntryPlan.howMuchTypeAmountE', { amount: typedAmountText(40, input.currency) })
    : !money.candidates.length ? shellWords.t('typedEntryPlan.addBankCashAccountFirst')
      : !account ? appShared.t('typedEntryPlan.whichAccountNoRuleHistory', { description, partly })
        : !cash ? `${money.question}${money.question && partly}`
          : '';
  const shown = { amount: format(amountCents), account: cash?.name || shellWords.t('typedEntryPlan.chooseAccount2') };
  const preview = account
    ? [account.name, ...labelText, isExpense ? shellWords.t('typedEntryPlan.from', shown) : shellWords.t('typedEntryPlan.into', shown)].join(' · ')
    : shellWords.t('typedEntryPlan.chooseAccount', { date: format(amountCents) });
  return {
    question, accountId: account?.id, accountName: account?.name, because, cashAccountId: cash?.id, cashAccountName: cash?.name,
    ...(money.because ? { cashBecause: money.because } : {}),
    moneyAccounts: money.candidates.map(a => ({ id: a.id, name: a.name, ...(a.code ? { code: a.code } : {}) })),
    labels, unknownLabels, payee, description, amountCents, isExpense, preview,
  };
}

/** A credit card account: a liability the business pays with (it is where card spending is owed). */
function isCardAccount(a: ChartAccount): boolean {
  if (String(a.type).toLowerCase() !== 'liability') return false;
  if (chosenKind(a)) return chosenKind(a) === 'credit_card';
  const words = `${a.name} ${a.category ?? ''} ${a.subtype ?? ''}`.toLowerCase();
  return /credit[\s_-]*card|\bcard\b|\bvisa\b|\bamex\b|american express|mastercard/.test(words);
}

/** Words in an account's name that tell it apart from others ("Chase" in "Chase Checking"); generic words are left out. */
const GENERIC_ACCOUNT_WORDS = new Set(['bank', 'account', 'accounts', 'checking', 'cheque', 'chequing', 'savings', 'saving', 'business',
  'operating', 'main', 'card', 'credit', 'cash', 'petty', 'current', 'the', 'and', 'for', 'with', 'from']);
const distinctiveWords = (name: string) =>
  name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 3 && !GENERIC_ACCOUNT_WORDS.has(w) && !/^\d+$/.test(w));

type MoneyHint = 'cash' | 'card' | 'bank';
/** What kind of money account this is, in the words the text uses: a card, a cash box, or a bank. */
const kindOf = (a: ChartAccount): MoneyHint => (isCardAccount(a) ? 'card' : /\bcash\b/i.test(a.name) ? 'cash' : 'bank');
/** The kind of account the text names, if it names one ("paid 40 gas card" → card). */
function moneyHint(text: string): MoneyHint | undefined {
  const t = text.toLowerCase();
  if (/\b(credit card|card|visa|amex|mastercard)\b/.test(t)) return 'card';
  if (/\b(cash|petty cash)\b/.test(t)) return 'cash';
  if (/\b(check|cheque|checking|wire|transfer|bank transfer)\b/.test(t)) return 'bank';
  return undefined;
}

/** The questions about the money's account, each a whole sentence for its kind and direction. */
function textNamesOther(name: string, hint: MoneyHint, isExpense: boolean): string {
  if (hint === 'card') return isExpense ? shellWords.t('typedEntryPlan.textNamesButSaysCard', { name }) : shellWords.t('typedEntryPlan.textNamesButSaysCard2', { name });
  if (hint === 'cash') return isExpense ? shellWords.t('typedEntryPlan.textNamesButSaysCash', { name }) : shellWords.t('typedEntryPlan.textNamesButSaysCash2', { name });
  return isExpense ? shellWords.t('typedEntryPlan.textNamesButSaysBank', { name }) : shellWords.t('typedEntryPlan.textNamesButSaysBank2', { name });
}

function whichOfKind(hint: MoneyHint, isExpense: boolean): string {
  if (hint === 'card') return isExpense ? shellWords.t('typedEntryPlan.whichCardAccountDidMoney') : shellWords.t('typedEntryPlan.whichCardAccountDidMoney2');
  if (hint === 'cash') return isExpense ? shellWords.t('typedEntryPlan.whichCashAccountDidMoney') : shellWords.t('typedEntryPlan.whichCashAccountDidMoney2');
  return isExpense ? shellWords.t('typedEntryPlan.whichBankAccountDidMoney') : shellWords.t('typedEntryPlan.whichBankAccountDidMoney2');
}

function noneOfKind(hint: MoneyHint, isExpense: boolean): string {
  if (hint === 'card') return isExpense ? shellWords.t('typedEntryPlan.textSaysCardButThere') : shellWords.t('typedEntryPlan.textSaysCardButThere2');
  if (hint === 'cash') return isExpense ? shellWords.t('typedEntryPlan.textSaysCashButThere') : shellWords.t('typedEntryPlan.textSaysCashButThere2');
  return isExpense ? shellWords.t('typedEntryPlan.textSaysBankButThere') : shellWords.t('typedEntryPlan.textSaysBankButThere2');
}

function chooseMoneyAccount(input: {
  text: string; isExpense: boolean; accounts: readonly ChartAccount[]; history: readonly Transaction[];
  payee?: string; description: string; chosenMoneyAccountId?: string; live: (a?: ChartAccount) => ChartAccount | undefined;
}): { account?: ChartAccount; because?: string; question: string; candidates: ChartAccount[] } {
  const { text, isExpense, accounts, history, payee, description, chosenMoneyAccountId, live } = input;
  const cashAccounts = accounts.filter(a => live(a) && resolveAccountRole(a) === 'cash');
  // money is paid out of a bank, cash box or card; it comes in to a bank or cash box (a card refund is a rare case: ask)
  const candidates = [...cashAccounts, ...(isExpense ? accounts.filter(a => live(a) && isCardAccount(a)) : [])];
  const ask = (question: string) => ({ question, candidates });
  if (!candidates.length) return ask('');

  const chosen = candidates.find(a => a.id === chosenMoneyAccountId);
  if (chosen) return { account: chosen, because: shellWords.t('typedEntryPlan.chosenYou'), question: '', candidates };

  // an account named in the text by a word only it has ("chase" → Chase Checking). A word of the payee
  // (@Amazon) is the merchant, not the account, so it never names one (Codex on #1122).
  const payeeWords = new Set(distinctiveWords(payee || ''));
  const lower = ` ${text.toLowerCase()} `;
  const named = candidates.filter(a => distinctiveWords(a.name).some(w => !payeeWords.has(w) && (lower.includes(` ${w} `) || lower.includes(` ${w},`))));
  const hint = moneyHint(text);
  if (named.length === 1) {
    // the name and the kind the text says disagree ("paid Amazon 40 cash" with an Amazon card): ask, never pick one
    if (hint && kindOf(named[0]) !== hint) {
      return ask(textNamesOther(named[0].name, hint, isExpense));
    }
    return { account: named[0], because: shellWords.t('typedEntryPlan.namedText'), question: '', candidates };
  }

  if (hint) {
    const ofKind = candidates.filter(a => kindOf(a) === hint);
    if (ofKind.length === 1) return { account: ofKind[0], because: hint === 'card' ? shellWords.t('typedEntryPlan.cardAccount') : hint === 'cash' ? shellWords.t('typedEntryPlan.cashAccount') : shellWords.t('typedEntryPlan.bankAccount'), question: '', candidates };
    return ask(ofKind.length ? whichOfKind(hint, isExpense) : noneOfKind(hint, isExpense));
  }

  if (candidates.length === 1) {
    return { account: candidates[0], because: isCardAccount(candidates[0]) ? shellWords.t('typedEntryPlan.onlyCardAccount') : shellWords.t('typedEntryPlan.onlyBankCashAccount'), question: '', candidates };
  }

  // the payee's earlier entries, when every one of them used the same money account
  const key = (payee || description).trim().toLowerCase();
  if (key) {
    const ids = new Set(candidates.map(a => a.id));
    const used: string[] = [];
    for (const t of history) {
      if (!isPostable(t)) continue;
      const who = String(t.payee || t.description || '').trim().toLowerCase();
      if (who !== key) continue;
      const side = (t.lines || []).filter(l => ids.has(l.accountId));
      if (side.length === 1) used.push(side[0].accountId);
    }
    if (used.length >= 2 && used.every(id => id === used[0])) {
      const account = candidates.find(a => a.id === used[0])!;
      return { account, because: shellWords.t('typedEntryPlan.sameAccountAsLastTimes', { count: used.length }), question: '', candidates };
    }
  }
  return ask(isExpense
    ? shellWords.t('typedEntryPlan.whichAccountDidMoneyCome')
    : shellWords.t('typedEntryPlan.whichAccountDidMoneyGo'));
}
