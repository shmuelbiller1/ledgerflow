/** Which bank lines an approved rule may record alone (docs/PLAN.md §20): nearly every case is one that must still ask. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { matchLinesByRules, ruleApprovedBy, ruleCannotRecordAlone, ruleTerms, type RuledInput } from '../areas/banking/domain/bankLineRules';
import type { WaitingBankLine } from '../areas/banking/domain/bankLineMatches';
import type { AutoRule, ChartAccount } from '../types';

const W = 'books-1';
const account = (id: string, type: string, over: object = {}) => ({ id, workspaceId: W, uid: 'u', code: id, name: id, type, balanceCents: 0, ...over }) as unknown as ChartAccount;
const accounts = [account('phone', 'expense'), account('travel', 'expense'), account('grants', 'income'), account('bank', 'asset', { category: 'Cash' }), account('loan', 'liability'), account('old', 'expense', { isArchived: true }), account('yen', 'expense', { currency: 'JPY' })];
const rule = (id: string, over: Partial<AutoRule> = {}): AutoRule => ({ id, uid: 'u', workspaceId: W, name: id, condition: { descriptionContains: 'NORTHWIND TELECOM' }, action: { targetAccountId: 'phone' }, confidence: 1, isHardened: true, createdAt: '2026-12-01', ...over });
const approved = (row: AutoRule): AutoRule => ({ ...row, recordAlone: { byUid: 'owner', at: '2026-12-01', terms: ruleTerms(row, W) } });
const line = (id: string, over: Partial<WaitingBankLine> = {}): WaitingBankLine => ({ id, date: '2026-12-10', description: 'CARD NORTHWIND TELECOM 8841', amountCents: -4_500, currency: 'USD', accountId: 'bank', source: 'plaid', ...over });
const run = (over: Partial<RuledInput> = {}) => matchLinesByRules({ workspaceId: W, home: 'USD', rules: [approved(rule('r1'))], context: { accounts, contacts: [], currency: 'USD' }, lines: [line('a')], settled: [], documents: [], movements: [], ...over });
const reasons = (over: Partial<RuledInput>) => run(over).map(found => found.reasons);

describe('a rule an owner approved', () => {
  test('covers one ordinary cost, and says to which account', () => {
    const [found] = run();
    assert.deepEqual([found.verdict, found.suggestion.accountId, found.rule], ['clear', 'phone', { id: 'r1', name: 'r1', approvedBy: 'owner' }]);
  });

  test('is not approved any more once what it catches or does is changed, or when it is copied to other books', () => {
    const yes = approved(rule('r1'));
    assert.equal(ruleApprovedBy(yes, W), 'owner');
    assert.equal(ruleApprovedBy({ ...yes, name: 'Phone', priority: 3, groupName: 'Bills' }, W), 'owner', 'its name and place may change');
    assert.equal(ruleApprovedBy({ ...yes, condition: { descriptionContains: 'NORTHWIND' } }, W), null);
    assert.equal(ruleApprovedBy({ ...yes, action: { targetAccountId: 'travel' } }, W), null);
    assert.equal(ruleApprovedBy({ ...yes, stopProcessingOnMatch: true }, W), null, 'it would hide a later rule that says something else');
    assert.equal(ruleApprovedBy(yes, 'books-2'), null);
    assert.deepEqual(run({ rules: [rule('r1')] }), [], 'a rule nobody approved records nothing');
  });

  test('paused, or in a paused group, covers nothing', () => {
    assert.deepEqual(run({ rules: [{ ...approved(rule('r1')), isActive: false }] }), []);
    assert.deepEqual(run({ rules: [approved(rule('r1')), rule('r2', { groupIsActive: false, condition: { descriptionContains: 'other' } })] }), []);
  });

  test('cannot be approved without words, or for anything but an income or cost account in the books’ currency', () => {
    const why = (over: Partial<AutoRule>) => ruleCannotRecordAlone(rule('r', over), { accounts, currency: 'USD' });
    assert.equal(why({}), null);
    assert.equal(why({ condition: { exactAmount: 45 } }), 'noWords');
    assert.equal(why({ condition: { descriptionContains: 'a -' } }), 'noWords');
    assert.equal(why({ action: { addTags: ['x'] } }), 'noAccount');
    assert.equal(why({ action: { targetAccountId: 'old' } }), 'noAccount');
    for (const target of ['bank', 'loan']) assert.equal(why({ action: { targetAccountId: target } }), 'accountKind');
    assert.equal(why({ action: { targetAccountId: 'yen' } }), 'accountCurrency');
    assert.equal(why({ action: { targetAccountId: 'phone', flagForReview: true } }), 'asksReview');
  });

  test('asks when another rule says another account, or a higher rule nobody approved decides', () => {
    const other = rule('r2', { action: { targetAccountId: 'travel' }, priority: 200 });
    assert.deepEqual(reasons({ rules: [approved(rule('r1')), other] }), [['rulesDisagree']]);
    assert.deepEqual(reasons({ rules: [approved(rule('r1')), { ...other, action: { flagForReview: true } }] }), [['rulesDisagree']]);
    assert.deepEqual(run({ rules: [approved(rule('r1')), { ...other, priority: 1 }] }), []);
    assert.deepEqual(reasons({ rules: [approved(rule('r1', { stopProcessingOnMatch: true })), other] }), [[]], 'the rule itself says to stop there');
  });

  test('asks about a refund, another currency, a changed or withdrawn line, and one taken back before', () => {
    assert.deepEqual(reasons({ lines: [line('a', { amountCents: 4_500 })] }), [['wrongWay']]);
    assert.deepEqual(reasons({ lines: [line('a', { currency: 'EUR' })] }), [['otherCurrency']]);
    assert.deepEqual(reasons({ lines: [line('a', { bankChange: 'modified' })] }), [['bankChanged']]);
    assert.deepEqual(reasons({ lines: [line('a', { stillReading: true })] }), [['stillReading']]);
    assert.deepEqual(reasons({ lines: [line('a', { undone: true })] }), [['undone']]);
    assert.deepEqual(reasons({ lines: [line('a', { accountId: undefined })] }), [['noBank']]);
    assert.deepEqual(reasons({ incomplete: true }), [['tooMany']]);
  });

  test('asks when an open bill of the same amount, or of that supplier, may be what is paid', () => {
    const bill = { id: 'b', kind: 'bill' as const, currency: 'USD', dueCents: 4_500 };
    assert.deepEqual(reasons({ documents: [bill] }), [['openDocument']]);
    assert.deepEqual(reasons({ documents: [{ ...bill, dueCents: 90_000, partyName: 'Northwind Telecom Ltd' }] }), [['openDocument']], 'it may be a part payment');
    assert.deepEqual(reasons({ documents: [{ ...bill, kind: 'invoice' }] }), [[]], 'an open invoice is not paid by money going out');
  });

  test('asks about two lines that look the same, also when one of them came from a file and is already done', () => {
    assert.deepEqual(reasons({ lines: [line('a'), line('b')] }), [['twice'], ['twice']]);
    assert.deepEqual(reasons({ lines: [line('a'), line('b', { date: '2026-12-11' })] }), [[], []], 'the next day is another purchase');
    assert.deepEqual(reasons({ settled: [{ id: 's', date: '2026-12-10', amountCents: -4_500, accountId: 'bank', source: 'plaid' }] }), [['twice']]);
    assert.deepEqual(reasons({ settled: [{ id: 's', date: '2026-12-08', amountCents: -4_500, accountId: 'bank', source: 'statement_import' }] }), [['twice']]);
    assert.deepEqual(reasons({ settled: [{ id: 's', date: '2026-11-10', amountCents: -4_500, accountId: 'bank', source: 'statement_import' }] }), [[]], 'last month is another bill');
  });

  test('asks when an entry typed by hand may hold the same money', () => {
    assert.deepEqual(reasons({ movements: [{ entryId: 'e', date: '2026-12-09', accountId: 'bank', amountCents: -4_500 }] }), [['alreadyRecorded']]);
    assert.deepEqual(reasons({ movements: [{ entryId: 'e', date: '2026-12-09', accountId: 'savings', amountCents: -4_500 }] }), [[]]);
  });
});
