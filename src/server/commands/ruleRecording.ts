import { optionalId200, recordId, z } from '../../lib/validation';
import { mayRecordByRule, ruleAccount, ruleCannotRecordAlone, ruleTerms, type RuleRefusal } from '../../areas/banking/domain/bankLineRules';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { formatCurrency } from '../../lib/moneyFormat';
import { recordMatchesOn } from '../../lib/scheduledWork';
import type { AutoRule } from '../../types';
import { HttpError } from '../auth/requestUser';
import { findBankLineMatches } from '../../areas/banking/server/bankLineMatchService';
import { loadBankRuleInputs } from '../../areas/banking/server/bankRuleService';
import { CommandRefusal } from '../utils/commandExecutor';
import { OWNERS, type CommandDefinition } from './types';

export const ruleRecordAloneInput = z.object({ workspaceId: optionalId200, id: recordId, on: z.boolean() }).strict();
type Result = { rule: AutoRule; on: boolean };

const WHY: Record<RuleRefusal, string> = {
  noWords: 'The rule must name words of the bank line (at least three letters or digits). An amount alone could catch anything.',
  noAccount: 'The rule does not name an account that is in use.',
  accountKind: 'The rule\'s account must be an income or a cost account.',
  accountCurrency: 'The rule\'s account is in another currency than the books.',
  asksReview: 'The rule asks for a review, moves money between accounts or changes an entry, so a person decides.',
};
const missing = () => Object.assign(new HttpError('Rule not found in this workspace.', 404), { code: 'NOT_FOUND' });
const nameOf = (rule: AutoRule) => rule.name || rule.id;

/**
 * An owner lets one bank rule record the lines it covers without asking, or takes that back (docs/PLAN.md §20). It works
 * only while recording alone is on, under that amount. The approval keeps the rule's terms: a later change of what the
 * rule catches or does ends it. Like the switch itself, no API key and no assistant draft may give it.
 */
export const ruleRecordAloneCommand: CommandDefinition<typeof ruleRecordAloneInput, Result> = {
  name: 'autorule.recordalone', apiKeyScope: 'write:rules', peopleOnly: true, input: ruleRecordAloneInput, roles: OWNERS,
  async handler(ctx, tx, input) {
    const { rules, context } = await loadBankRuleInputs(ctx.db, tx, ctx.workspaceId);
    const rule = rules.find(row => row.id === input.id);
    if (!rule) throw missing();
    const why = input.on ? ruleCannotRecordAlone(rule, context) : null;
    if (why) throw new CommandRefusal(WHY[why], 409, 'RULE_NOT_CERTAIN');
    const account = input.on ? ruleAccount(rule, context) : undefined;
    const recordAlone = input.on && account
      ? { byUid: ctx.actor, at: new Date().toISOString(), terms: ruleTerms(rule, ctx.workspaceId, account.id), accountId: account.id }
      : null;
    tx.update(ctx.db.collection('autoRules').doc(rule.id), { recordAlone, updatedAt: new Date().toISOString() });
    return { rule: { ...rule, recordAlone }, on: input.on };
  },
  async preview(ctx, input) {
    const { rules, context } = await loadBankRuleInputs(ctx.db, null, ctx.workspaceId);
    const rule = rules.find(row => row.id === input.id);
    if (!rule) throw missing();
    if (!input.on) return { title: `Ask again about "${nameOf(rule)}"`, lines: ['Nothing already recorded changes'] };
    const why = ruleCannotRecordAlone(rule, context);
    if (why) throw new CommandRefusal(WHY[why], 409, 'RULE_NOT_CERTAIN');
    const account = ruleAccount(rule, context)!;
    const home = bookCurrencyFrom(ctx.workspace as never) ?? '';
    const on = recordMatchesOn(ctx.workspace, home);
    // what it would do to the lines that wait now, by the same check the daily run uses
    const { ruled } = await findBankLineMatches(ctx.db, ctx.workspaceId, ctx.workspace, {
      trying: { ...rule, recordAlone: { byUid: ctx.actor, at: '', terms: ruleTerms(rule, ctx.workspaceId, account.id), accountId: account.id } },
    });
    const covered = ruled.filter(found => found.rule.id === rule.id);
    const alone = covered.filter(found => mayRecordByRule(found, on ?? { askAboveCents: Number.MAX_SAFE_INTEGER }, ctx.workspace));
    return {
      title: `Record what "${nameOf(rule)}" covers without asking`,
      lines: [
        ...alone.slice(0, 5).map(({ line, suggestion }) => `${line.date} ${line.description}, ${formatCurrency(line.amountCents, home)}: ${suggestion.accountName ?? suggestion.accountId}`),
        ...(alone.length > 5 ? [`and ${alone.length - 5} more`] : []),
        on ? `Always asks above ${formatCurrency(on.askAboveCents, home)}` : 'Recording alone is off for these books, so nothing is recorded until an owner turns it on in Settings → Schedule',
        'No sales tax or VAT is split off. Each entry is marked and can be undone',
      ],
      counts: { recorded: alone.length, asked: covered.length - alone.length },
    };
  },
  audit(_input, result) {
    return {
      action: 'AUTO_RULE_RECORDS_ALONE', entityType: 'autoRules', entityId: result.rule.id,
      description: result.on ? `Rule "${nameOf(result.rule)}" may record the bank lines it covers without asking` : `Rule "${nameOf(result.rule)}" asks again`,
      details: { on: result.on, terms: result.rule.recordAlone?.terms ?? null, accountId: result.rule.recordAlone?.accountId ?? null },
    };
  },
  inverse(input, result) { return result.on ? { command: 'autorule.recordalone', input: { id: input.id, on: false } } : null; },
  risk: 'normal',
  describe: {
    sentence: 'Let one bank rule record the bank lines it covers without asking, or ask again. Changing what the rule catches or does ends the approval; do not use it to change the rule itself.',
    example: { id: 'rule_123', on: true },
    refusals: [
      { code: 'NOT_FOUND', when: 'The rule is not in the selected workspace.', next: 'Reload the rules list and choose an existing rule.' },
      { code: 'RULE_NOT_CERTAIN', when: 'The rule names no words, no usable income or cost account, or asks for a review.', next: 'Change the rule, then approve it.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not the workspace owner.', next: 'Ask the owner to approve the rule.' },
      { code: 'PERSON_ONLY', when: 'The call came from an API key.', next: 'Sign in and approve it in Settings → Rules.' },
    ],
  },
};
