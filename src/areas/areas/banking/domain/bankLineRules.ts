/**
 * Which waiting bank lines does an approved rule cover (docs/PLAN.md §20: "this phone company is always Phone expense")?
 * Used by the approval's preview, the daily run and, once more, inside each save, so all three agree.
 *
 * An owner approves one rule at a time. The approval holds the rule's own terms, so a rule that is changed afterwards, by
 * anyone, is not approved any more. `clear` means one answer only: the approved rule decides the account, no other rule
 * says something else, and the money cannot be in the books or on an open invoice or bill already. A check that cannot be
 * made means `ask`.
 */
import type { AutoRule, ChartAccount } from '../../../types';
import { resolveAccountRole } from '../../../lib/accountUtils';
import { ownWords, SAME_MONEY_DAYS, says, wordsOf, type OpenDocument, type RecordedMovement, type WaitingBankLine } from './bankLineMatches';
import { suggestFromRules, type BankRuleContext, type BankRuleSuggestion } from './bankRules';
import { byCodeUnit } from '../../../lib/codeUnitOrder';
import { workspaceRole } from '../../../lib/periodLock';
import type { RecordMatchesSwitch } from '../../../lib/scheduledWork';

export type RuleAskReason = 'rulesDisagree' | 'wrongWay' | 'openDocument' | 'twice' | 'alreadyRecorded' | 'otherCurrency' | 'noBank' | 'bankChanged' | 'stillReading' | 'undone' | 'tooMany';
export interface RuledBankLine {
  line: WaitingBankLine;
  rule: { id: string; name: string; approvedBy: string };
  /** what is recorded: the account, and the contact and labels the rules name */
  suggestion: BankRuleSuggestion & { accountId: string };
  verdict: 'clear' | 'ask';
  reasons: RuleAskReason[];
}
/** A bank line that is no longer waiting: the same money may have come in twice, from the bank and from a file. */
export interface SettledBankLine { id: string; date: string; amountCents: number; accountId?: string; source?: string }

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([, held]) => held !== undefined && held !== null && held !== '').sort(([a], [b]) => byCodeUnit(a, b)).map(([key, held]) => [key, sorted(held)]));
};
/** What a rule catches, what it does, whether it hides the rules after it, and the account id it targets, in these books. The name, the group and the order may change freely. */
export const ruleTerms = (
  rule: Pick<AutoRule, 'condition' | 'action' | 'stopProcessingOnMatch'>,
  workspaceId: string,
  accountId?: string,
): string => {
  const boundId = accountId ?? rule.action?.targetAccountId ?? rule.action?.targetNodeId ?? null;
  return JSON.stringify([workspaceId, sorted(rule.condition ?? {}), sorted(rule.action ?? {}), rule.stopProcessingOnMatch === true, boundId]);
};

/** The owner who approved the rule as it stands now (bound to its resolved account id), or null. */
export const ruleApprovedBy = (rule: AutoRule, workspaceId: string, accountId?: string): string | null => {
  const explicitId = rule.action?.targetAccountId || rule.action?.targetNodeId;
  const boundId = accountId ?? explicitId;
  if (!boundId || (explicitId && accountId && explicitId !== accountId)) return null;
  if (rule.recordAlone?.accountId && rule.recordAlone.accountId !== boundId) return null;
  return rule.recordAlone?.byUid && rule.recordAlone.terms === ruleTerms(rule, workspaceId, boundId) ? rule.recordAlone.byUid : null;
};

const WAY: Record<string, 'in' | 'out' | undefined> = { expense: 'out', cogs: 'out', revenue: 'in' };
export type RuleRefusal = 'noWords' | 'noAccount' | 'accountKind' | 'accountCurrency' | 'asksReview';

/** Why this rule can never record alone, or null. It must name words of the bank line and one ordinary income or cost account. */
export function ruleCannotRecordAlone(rule: AutoRule, context: BankRuleContext): RuleRefusal | null {
  const { condition = {}, action = {} } = rule as Partial<AutoRule>;
  const longEnough = (text: string | undefined) => (text ?? '').replace(/[^\p{L}\p{N}]+/gu, '').length >= 3;
  if (![condition.descriptionContains, condition.descriptionStartsWith, condition.vendor].some(longEnough)) return 'noWords';
  if (action.flagForReview || action.deleteTransaction || action.setAmountCents !== undefined || action.targetTransactionKind === 'transfer') return 'asksReview';
  const account = ruleAccount(rule, context);
  if (!account) return 'noAccount';
  if (!WAY[resolveAccountRole(account)]) return 'accountKind';
  if (account.currency && context.currency && account.currency.toUpperCase() !== context.currency.toUpperCase()) return 'accountCurrency';
  return null;
}
const isUsable = (account: ChartAccount) => !account.archived && !account.isArchived && account.isActive !== false;

/** The single usable account a rule resolves to, or undefined when missing or ambiguous by name. */
export function ruleAccount(rule: AutoRule, context: BankRuleContext): ChartAccount | undefined {
  const { targetAccountId, targetNodeId, targetCategory } = rule.action ?? {};
  const id = targetAccountId || targetNodeId;
  const usable = (context.accounts ?? []).filter(isUsable);
  if (id) return usable.find(account => account.id === id);
  if (!targetCategory) return undefined;
  const named = usable.filter(account => account.name === targetCategory);
  return named.length === 1 ? named[0] : undefined;
}

export interface RuledInput {
  workspaceId: string; home: string; rules: AutoRule[]; context: BankRuleContext;
  lines: WaitingBankLine[]; settled: SettledBankLine[]; documents: OpenDocument[]; movements: RecordedMovement[];
  incomplete?: boolean;
}

/** The approved rule that decides this line's account, with what the rules say about it. The one place that chooses. */
export function approvedRuleFor(input: Pick<RuledInput, 'workspaceId' | 'rules' | 'context'>, line: Pick<WaitingBankLine, 'description' | 'amountCents' | 'date'>): Pick<RuledBankLine, 'rule' | 'suggestion'> & { disagree: boolean } | null {
  const { workspaceId, rules, context } = input;
  const all = suggestFromRules(rules, line, context);
  if (!all?.accountId) return null;
  // what each rule that matched says by itself: the first with an account decides, and the others may not say another
  const said = all.ruleIds.map(id => rules.find(rule => rule.id === id)!).map(rule => ({ rule, own: suggestFromRules([{ ...rule, groupIsActive: undefined }], line, context) }));
  const deciding = said.find(({ own }) => own?.accountId)?.rule;
  const account = deciding ? ruleAccount(deciding, context) : undefined;
  const approvedBy = deciding && account && all.accountId === account.id && !ruleCannotRecordAlone(deciding, context)
    ? ruleApprovedBy(deciding, workspaceId, account.id)
    : null;
  if (!deciding || !approvedBy) return null;
  const disagree = said.some(({ rule, own }) => (own?.accountId && own.accountId !== all.accountId) || (own?.contactId && own.contactId !== all.contactId) || rule.action?.flagForReview);
  return { rule: { id: deciding.id, name: deciding.name || all.accountName || deciding.id, approvedBy }, suggestion: { ...all, accountId: all.accountId }, disagree };
}

const day = (date: string) => Date.parse(`${date.slice(0, 10)}T00:00:00Z`);
const near = (a: string, b: string) => !(Math.abs(day(a) - day(b)) > SAME_MONEY_DAYS * 86_400_000);

export function matchLinesByRules(input: RuledInput): RuledBankLine[] {
  const { home, context, documents, movements, settled, incomplete } = input;
  const accounts = new Map((context.accounts ?? []).map(account => [account.id, account]));
  const twin = (a: Pick<WaitingBankLine, 'id' | 'accountId' | 'amountCents'>, b: Pick<WaitingBankLine, 'id' | 'accountId' | 'amountCents'>) =>
    a.id !== b.id && a.amountCents === b.amountCents && (!a.accountId || !b.accountId || a.accountId === b.accountId);
  const found: RuledBankLine[] = [];
  for (const line of input.lines) {
    if (!line.amountCents) continue;
    const decided = approvedRuleFor(input, line);
    if (!decided) continue;
    const { rule, suggestion, disagree } = decided;
    const reasons = new Set<RuleAskReason>();
    if (disagree) reasons.add('rulesDisagree');
    const onlyBank = input.rules.find(row => row.id === rule.id)?.action.bankAccountId;
    if (!line.accountId || (onlyBank && onlyBank !== line.accountId)) reasons.add('noBank');
    // a refund on a cost account, or money out of an income account, is not the ordinary case the owner said yes to
    if (WAY[resolveAccountRole(accounts.get(suggestion.accountId))] !== (line.amountCents > 0 ? 'in' : 'out')) reasons.add('wrongWay');
    if (line.currency !== home) reasons.add('otherCurrency');
    if (line.bankChange) reasons.add('bankChanged');
    if (line.stillReading) reasons.add('stillReading');
    if (line.undone) reasons.add('undone');
    if (incomplete || !Number.isFinite(day(line.date))) reasons.add('tooMany');
    const kind = line.amountCents > 0 ? 'invoice' : 'bill';
    const text = wordsOf(line.description);
    // it may be paying what is still owed, in full or in part: then it is a payment, not a new cost or new income
    if (documents.some(doc => doc.kind === kind && ((doc.currency === line.currency && doc.dueCents === Math.abs(line.amountCents))
      || (doc.partyId && doc.partyId === suggestion.contactId) || says(text, ownWords(doc.partyName))))) reasons.add('openDocument');
    // two lines that look the same may be one payment. A shop visited twice in one day waits for a person, once
    if (input.lines.some(other => twin(line, other) && (other.date === line.date || ((other.source ?? '') !== (line.source ?? '') && near(other.date, line.date))))
      || settled.some(other => twin(line, other) && (other.date === line.date || ((other.source ?? '') !== (line.source ?? '') && near(other.date, line.date))))) reasons.add('twice');
    if (movements.some(move => move.amountCents === line.amountCents && (!line.accountId || move.accountId === line.accountId) && near(move.date, line.date))) reasons.add('alreadyRecorded');
    found.push({ line, rule, suggestion, verdict: reasons.size ? 'ask' : 'clear', reasons: [...reasons] });
  }
  return found.sort((a, b) => Number(a.verdict === 'ask') - Number(b.verdict === 'ask') || byCodeUnit(a.line.date, b.line.date) || byCodeUnit(a.line.id, b.line.id));
}

/** A line an approved rule covers, certain and not above the owner's amount. The owner who approved the rule must still be one. */
export const mayRecordByRule = (found: RuledBankLine, on: RecordMatchesSwitch, workspace: unknown): boolean =>
  found.verdict === 'clear' && Math.abs(found.line.amountCents) <= (on.askAboveCents ?? 0) && workspaceRole(workspace as never, found.rule.approvedBy) === 'owner';
