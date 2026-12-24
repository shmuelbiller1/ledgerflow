/** AI-assisted setup: the checks on a plan, what is read from files, what is hidden from the model, and what is saved. */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { hidePrivateNames, oldAccounts } from '../lib/setupFiles';
import { numberedAccounts, setupPlanProblems, setupPlanSchema, usableSetupPlan, type SetupPlan } from '../lib/setupPlan';
import { accountsToSend, axesWithPlan, valuesToSave } from '../lib/setupPlanApply';
import { withBusyRetry } from '../server/services/aiGateway';
import { planBusinessSetup } from '../server/services/businessSetup';
import type { ModelClient } from '../server/services/assistantTurn';

export const goodPlan = (): SetupPlan => setupPlanSchema.parse({
  business: { name: 'Fern & Co', currency: 'USD', fiscalYearStartMonth: 1, summary: 'Two shops.' },
  labels: [{ id: 'location', name: 'Shop', role: 'informational', requiredOn: ['4000'], why: 'Which shop earns', values: [{ code: 'STAND', name: 'Market stand', parent: 'NORTH' }, { code: 'NORTH', name: 'North', aliases: ['Old north'] }, { code: 'SOUTH', name: 'South' }] }],
  accounts: [
    { code: '1000', name: 'Bank', type: 'asset', kind: 'bank' }, { code: '1100', name: 'לקוחות', type: 'asset', kind: 'receivable' }, { code: '2000', name: 'Suppliers', type: 'liability', kind: 'payable' },
    { code: '4000', name: 'Sales', type: 'revenue' }, { code: '5000', name: 'Rent', type: 'expense' }, { code: '1010', name: 'Euro bank', type: 'asset', kind: 'bank', currency: 'EUR' }],
  oldAccounts: [{ from: 'Rent North', account: '5000', labels: { location: 'NORTH' } }],
  rules: [{ contains: 'RENT', account: '5000' }, { contains: 'RENT NORTH LLC', account: '5000', labels: { location: 'NORTH' } }],
  owners: [], whatGoesWhere: [], questions: [],
});

describe('checks on a setup plan', () => {
  test('a plan that fits together has no problems', () => assert.deepEqual(setupPlanProblems(goodPlan(), [{ name: 'Rent North', type: 'expense' }]), []));
  const broken: Array<[string, (p: SetupPlan) => void, RegExp]> = [
    ['a parent that is not there', p => { p.labels[0].values[0].parent = 'EAST'; }, /parent "EAST"/],
    ['a circle of parents', p => { p.labels[0].values[1].parent = 'STAND'; }, /inside itself/],
    ['a rule to a missing account', p => { p.rules[0].account = '9999'; }, /account 9999, which is not in the plan/],
    ['a rule to a missing value', p => { p.rules[1].labels = { location: 'EAST' }; }, /"EAST", which is not a value code/],
    ['a branch inside an account name', p => { p.accounts[4].name = 'Rent South'; }, /holds "South"/],
    ['no account for invoices', p => { p.accounts[1].kind = null; }, /kind "receivable"/],
    ['a kind that does not fit the type', p => { p.accounts[4].kind = 'bank'; }, /is for type asset/],
    ['the same label twice', p => { p.labels.push({ ...p.labels[0], id: 'site', name: 'Site' }); }, /hold the same things/],
    ['owners over 100%', p => { p.owners = [{ company: 'F', owner: 'A', percent: 60 }, { company: 'F', owner: 'B', percent: 60 }]; }, /120%/],
  ];
  for (const [name, change, words] of broken) test(name, () => { const p = goodPlan(); change(p); assert.match(setupPlanProblems(p).join('\n'), words); });
  test('a forgotten, invented or wrongly typed old account is named', () => {
    const said = setupPlanProblems(goodPlan(), [{ name: 'Petty cash', type: 'asset' }]).join('\n');
    assert.match(said, /"Petty cash" has no place/); assert.match(said, /"Rent North" is not an account in the person's file/);
    assert.match(setupPlanProblems(goodPlan(), [{ name: 'Rent North', type: 'liability' }]).join('\n'), /is of type liability but goes to 5000/);
  });
  test('an account code that is a word becomes a free number everywhere; a code of the person\'s own stays', () => {
    const p = goodPlan(); p.accounts[4].code = 'rent'; p.accounts[3].code = 'A-40'; p.accounts[0].code = 'bank'; p.accounts[1].code = '1000'; p.labels[0].requiredOn = ['rent'];
    for (const r of [...p.rules, ...p.oldAccounts]) r.account = 'rent';
    const n = numberedAccounts(p);
    assert.deepEqual(n.accounts.map(a => a.code), ['1020', '1000', '2000', 'A-40', '5000', '1010']);
    assert.deepEqual(n.labels[0].requiredOn, ['5000']); assert.ok([...n.rules, ...n.oldAccounts].every(r => r.account === '5000')); assert.deepEqual(setupPlanProblems(n), []);
  });
  test('what points nowhere is left out and counted, never saved', () => {
    const p = goodPlan(); p.rules[0].account = '9999'; p.rules[1].labels = { location: 'EAST' }; p.labels[0].values[0].parent = 'EAST';
    const { plan, left } = usableSetupPlan(p);
    assert.equal(left, 3); assert.equal(plan.rules.length, 1); assert.deepEqual(plan.rules[0].labels, {}); assert.equal(plan.labels[0].values[0].parent, null);
    assert.deepEqual(setupPlanProblems(plan), []);
  });
});

describe('files a person brings', () => {
  test('a list of accounts is read; a bank list or entries with an account column is not one', () => {
    assert.deepEqual(oldAccounts([{ name: 'tb.csv', text: 'Account,Type,Balance\n"Rent, North",Expense,10\nVisa,Credit Card,5\nOdd one,Whatever,1\nTotal,,16' }]),
      [{ name: 'Rent, North', type: 'expense' }, { name: 'Visa', type: 'liability' }, { name: 'Odd one' }]);
    assert.deepEqual(oldAccounts([{ name: 'חשבונות.csv', text: 'שם חשבון;סוג;יתרה\n"מע""מ לתשלום";התחייבויות;4' }]), [{ name: 'מע"מ לתשלום', type: 'liability' }]);
    assert.deepEqual(oldAccounts([{ name: 'bank.csv', text: 'Date,Account,Amount\n2026-10-01,Checking,4' }, { name: 'notes.txt', text: 'Account\nJust words' }]), []);
  });
  test('names of patients and the like become numbers in every file; other columns stay', () => {
    const [visits, notes] = hidePrivateNames([{ name: 'v.csv', text: 'Date,Patient,Doctor\n1,Ann Lee,Falk\n2,Ann Lee-Park,Lin\n3,Ann Lee,Lin' }, { name: 'n.txt', text: 'Ann Lee-Park owes 5. Ann Lee paid.' }]);
    assert.equal(visits.text, 'Date,Patient,Doctor\n1,Person 1,Falk\n2,Person 2,Lin\n3,Person 1,Lin');
    assert.equal(notes.text, 'Person 2 owes 5. Person 1 paid.');
  });
});

describe('asking the model', () => {
  const client = (answers: Array<string | Error>, seen: unknown[] = []): ModelClient => ({ models: { generateContent: async (req: { contents?: unknown }) => {
    seen.push(structuredClone(req.contents)); const next = answers.shift(); if (next instanceof Error) throw next; return { text: next };
  } } }) as unknown as ModelClient;
  const request = { story: 'Two shops', files: [{ name: 'v.csv', text: 'Patient\nAnn Lee' }], today: '2026-12-24' };
  test('a wrong plan goes back with what is wrong, and the corrected one is given', async () => {
    const wrong = goodPlan(); wrong.rules[0].account = '9999';
    const seen: unknown[] = [];
    const right = { ...goodPlan(), oldAccounts: [] };
    const result = await planBusinessSetup(client([`Here:\n\`\`\`json\n${JSON.stringify({ ...wrong, oldAccounts: [] })}\n\`\`\``, JSON.stringify(right)], seen), 'm', request);
    assert.equal(result.rounds, 2); assert.deepEqual(result.problems, []); assert.deepEqual(result.plan, right);
    assert.match(JSON.stringify(seen[1]), /account 9999/); assert.doesNotMatch(JSON.stringify(seen), /Ann Lee/);
  });
  test('a correction that is worse or fails keeps the better plan; a first call that fails is an error', async () => {
    const wrong = { ...goodPlan(), oldAccounts: [] }; wrong.rules[0].account = '9999';
    const worse = structuredClone(wrong); worse.rules[1].account = '8888';
    assert.deepEqual((await planBusinessSetup(client([JSON.stringify(wrong), JSON.stringify(worse), new Error('busy')]), 'm', request)).plan, wrong);
    await assert.rejects(planBusinessSetup(client([new Error('busy')]), 'm', request), /busy/);
    assert.equal((await planBusinessSetup(client(['no', 'no', 'no']), 'm', request)).plan, null);
  });
  test('the deadline also stops a call that hangs behind the retry step', async t => {
    const hangs = { models: { generateContent: (req: { config: { abortSignal?: AbortSignal } }) => new Promise((_done, fail) => { req.config.abortSignal?.addEventListener('abort', () => fail(new Error('stopped'))); }) } } as unknown as ModelClient;
    const began = performance.now();
    const awake = setInterval(() => undefined, 50); // the deadline's own timer does not keep the process alive
    t.after(() => clearInterval(awake));
    await assert.rejects(planBusinessSetup(withBusyRetry(hangs)!, 'm', request, { until: began + 150 }));
    assert.ok(performance.now() - began < 3_000);
  });
  test('no time left: the plan that is there is given without another call', async () => {
    const wrong = { ...goodPlan(), oldAccounts: [] }; wrong.rules[0].account = '9999';
    const result = await planBusinessSetup(client([JSON.stringify(wrong)]), 'm', request, { until: performance.now() + 4_000 });
    assert.equal(result.rounds, 1); assert.equal(result.problems.length, 1);
  });
});

describe('what an accepted plan saves', () => {
  test('accounts say what they are for in any language, and never take a number that stays in use', () => {
    const sent = accountsToSend(goodPlan(), [{ id: 'x', name: 'Rounding', code: '1100', type: 'asset' }, { id: 'y', name: 'sales', code: '4100', type: 'income' }], 'USD');
    assert.deepEqual(sent.find(a => a.name === 'לקוחות'), { name: 'לקוחות', code: '1101', type: 'asset', category: 'Receivables' });
    assert.equal(sent.some(a => a.name === 'Sales'), false, 'already there under another number');
    assert.deepEqual(sent.find(a => a.name === 'Euro bank'), { name: 'Euro bank', code: '1010', type: 'asset', category: 'Cash', subtype: 'bank', currency: 'EUR' });
    assert.equal('currency' in sent.find(a => a.name === 'Bank')!, false);
  });
  test('new books take the plan\'s labels; books with entries keep a label that exists as it is', () => {
    const saved = [{ id: 'category', name: 'Category' }, { id: 'location', name: 'Location', sortOrder: 3 }];
    const ids = new Map([['4000', 'acc-sales']]);
    assert.deepEqual(axesWithPlan(saved, goodPlan(), ids, false, '2026-12-24'), [saved[0], { id: 'location', name: 'Shop', sortOrder: 3, role: 'informational', requiredOn: { accountIds: ['acc-sales'], since: '' } }]);
    assert.deepEqual(axesWithPlan(saved, goodPlan(), ids, true, '2026-12-24'), saved);
  });
  test('parents come first, and a value that exists by name is used, not doubled', () => {
    const { nodes, codeOf } = valuesToSave(goodPlan(), [{ id: 'N1', dimensionId: 'location', description: 'north' }]);
    assert.deepEqual(nodes.map(n => [n.id, n.parentId]), [['SOUTH', undefined], ['STAND', 'N1']]);
    assert.equal(codeOf.get('location/NORTH'), 'N1');
  });
});
