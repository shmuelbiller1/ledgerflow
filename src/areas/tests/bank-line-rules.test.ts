/** Which bank lines an approved rule may record alone (docs/PLAN.md §20): nearly every case is one that must still ask. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { matchLinesByRules, ruleApprovedBy, ruleCannotRecordAlone, ruleTerms, type RuledInput } from '../areas/banking/domain/bankLineRules';
import type { WaitingBankLine } from '../areas/banking/domain/bankLineMatches';
import { chartAccountCreateCommand, chartAccountUpdateCommand } from '../server/commands/chartAccounts';
import { ruleRecordAloneCommand } from '../server/commands/ruleRecording';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace } from './helpers/commandTestUtils';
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

  test('an approval on a rule naming an account by category is bound to that account id', () => {
    const namedAccounts = [
      account('acc_phone', 'expense', { name: 'Phone' }),
      account('acc_travel', 'expense', { name: 'Travel' }),
      account('bank', 'asset', { category: 'Cash' }),
    ];
    const namedRule = rule('r_named', { action: { targetCategory: 'Phone' } });
    // Approval stamped while "Phone" belonged to acc_phone
    const stamped: AutoRule = {
      ...namedRule,
      recordAlone: { byUid: 'owner', at: '2026-12-01', terms: ruleTerms(namedRule, W, 'acc_phone'), accountId: 'acc_phone' },
    };
    const initial = matchLinesByRules({
      workspaceId: W, home: 'USD', rules: [stamped],
      context: { accounts: namedAccounts, contacts: [], currency: 'USD' },
      lines: [line('a')], settled: [], documents: [], movements: [],
    });
    assert.equal(initial.length, 1);
    assert.equal(initial[0].suggestion.accountId, 'acc_phone');

    // Renaming acc_phone away and renaming acc_travel to "Phone" must NOT keep the approval
    const renamed = [
      account('acc_phone', 'expense', { name: 'Legacy Phone' }),
      account('acc_travel', 'expense', { name: 'Phone' }),
      account('bank', 'asset', { category: 'Cash' }),
    ];
    assert.deepEqual(matchLinesByRules({
      workspaceId: W, home: 'USD', rules: [stamped],
      context: { accounts: renamed, contacts: [], currency: 'USD' },
      lines: [line('a')], settled: [], documents: [], movements: [],
    }), []);

    // Adding a second active account named "Phone" (even sorted earlier) must NOT redirect or keep the approval
    const duplicated = [
      account('acc_aaa', 'expense', { name: 'Phone' }),
      account('acc_phone', 'expense', { name: 'Phone' }),
      account('bank', 'asset', { category: 'Cash' }),
    ];
    assert.deepEqual(matchLinesByRules({
      workspaceId: W, home: 'USD', rules: [stamped],
      context: { accounts: duplicated, contacts: [], currency: 'USD' },
      lines: [line('a')], settled: [], documents: [], movements: [],
    }), []);
    assert.equal(ruleCannotRecordAlone(namedRule, { accounts: duplicated, currency: 'USD' }), 'noAccount');

    // Without an account id bound (e.g. legacy name-only approval), approval does not hold
    assert.equal(ruleApprovedBy({ ...namedRule, recordAlone: { byUid: 'owner', at: '2026-12-01', terms: JSON.stringify([W, namedRule.condition, namedRule.action, false]) } }, W, 'acc_phone'), null);
    assert.equal(ruleApprovedBy(stamped, W), null, 'name-only rule requires resolved account id');
  });

  test('autorule.recordalone binds targetCategory to account id; chartaccount.update and chartaccount.create cannot redirect it', async () => {
    const db = new MemoryDb();
    const acct = { uid: 'acct-1', email: 'acct@example.test', aal: 'aal2', auth_time: owner.auth_time };
    seedWorkspace(db, W, { currency: 'USD', members: [owner.uid, acct.uid], roles: { [owner.uid]: 'owner', [acct.uid]: 'accountant' } });
    db.seed('chartAccounts/acc_phone', { id: 'acc_phone', workspaceId: W, uid: owner.uid, code: '6100', name: 'Phone', type: 'expense', category: 'Expense', balanceCents: 0, isActive: true });
    db.seed('chartAccounts/acc_travel', { id: 'acc_travel', workspaceId: W, uid: owner.uid, code: '6200', name: 'Travel', type: 'expense', category: 'Expense', balanceCents: 0, isActive: true });
    db.seed('chartAccounts/bank', { id: 'bank', workspaceId: W, uid: owner.uid, code: '1000', name: 'Bank', type: 'asset', category: 'Cash', balanceCents: 0, isActive: true });
    db.seed('autoRules/r_named', {
      id: 'r_named', uid: owner.uid, workspaceId: W, name: 'Phone by name',
      condition: { descriptionContains: 'NORTHWIND TELECOM' },
      action: { targetCategory: 'Phone' },
      confidence: 1, isHardened: true, isActive: true, createdAt: '2026-12-01',
    });

    const runCmd = (definition: unknown, user: typeof owner, input: unknown) =>
      runRegisteredCommand(fakeRequest(user, { workspaceId: W, input }), { definition: definition as never, workspaceId: W, input }, runnerDependencies(db));

    const approvedRes = await runCmd(ruleRecordAloneCommand, owner, { id: 'r_named', on: true });
    assert.equal(approvedRes.ok, true);
    assert.equal(((approvedRes as { ok: true; data: { rule: AutoRule } }).data.rule.recordAlone)?.accountId, 'acc_phone');

    const evalRule = async () => {
      const storedRule = db.read('autoRules/r_named') as unknown as AutoRule;
      const chartSnap = await db.collection('chartAccounts').where('workspaceId', '==', W).get();
      const chart = chartSnap.docs.map(d => ({ ...d.data(), id: d.id }) as unknown as ChartAccount);
      return matchLinesByRules({
        workspaceId: W, home: 'USD', rules: [storedRule],
        context: { accounts: chart, contacts: [], currency: 'USD' },
        lines: [line('a')], settled: [], documents: [], movements: [],
      });
    };

    const initial = await evalRule();
    assert.equal(initial.length, 1);
    assert.equal(initial[0].suggestion.accountId, 'acc_phone');

    // Accountant renames acc_phone away and renames acc_travel to "Phone"
    assert.equal((await runCmd(chartAccountUpdateCommand, acct, { id: 'acc_phone', name: 'Old Phone' })).ok, true);
    assert.equal((await runCmd(chartAccountUpdateCommand, acct, { id: 'acc_travel', name: 'Phone' })).ok, true);
    assert.deepEqual(await evalRule(), [], 'renaming accounts must not redirect an approved rule');

    // Restore names and add a second active account named "Phone"
    assert.equal((await runCmd(chartAccountUpdateCommand, acct, { id: 'acc_travel', name: 'Travel' })).ok, true);
    assert.equal((await runCmd(chartAccountUpdateCommand, acct, { id: 'acc_phone', name: 'Phone' })).ok, true);
    assert.equal((await evalRule()).length, 1);
    assert.equal((await runCmd(chartAccountCreateCommand, acct, { code: '6199', name: 'Phone', type: 'expense', category: 'Expense' })).ok, true);
    assert.deepEqual(await evalRule(), [], 'adding a second account with the same name must invalidate the approval');
  });
});
