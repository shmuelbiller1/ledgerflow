/** Twelve individual bank matches on the real sandbox and books. No live writes before approval. */
import assert from 'node:assert/strict';
import { after, before, describe, test, type TestContext } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { sandboxFixture } from './helpers/floSandbox';
import { openAiCompatibleClient } from '../server/services/openAiCompatibleClient';
import { runAssistantTurn } from '../server/services/assistantTurn';
import { proposeBatchTool } from '../server/services/assistantBatchTool';
import { matchFieldsOf, withMatchFields } from '../lib/sandboxReviewContract';

const url = process.env.LF_TEST_DATABASE_URL;
describe('FLO-12: twelve bank matches in one reviewed draft', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());
  async function setup(t: TestContext, currency: 'USD' | 'JPY') {
    const f = await sandboxFixture(live, t, { prefix: 'flo12bank', workspace: { currency }, tables: ['bankLines'] });
    const pairs: Array<{ entry: string; line: string; amount: number }> = [];
    for (let i = 1; i <= 12; i++) {
      const entry = f.id(`entry-${i}`), line = f.id(`line-${i}`), amount = i * 100;
      await live.doc(`transactions/${entry}`).create({ workspaceId: f.workspaceId, uid: f.owner.uid, date: '2026-09-01', description: `Rent ${i}`, type: 'journal', currency,
        totalAmountCents: amount, lines: [{ accountId: f.id('rent'), amountCents: amount }, { accountId: f.id('bank'), amountCents: -amount }] });
      await live.doc(`bankLines/${line}`).create({ id: line, workspaceId: f.workspaceId, bankAccountId: f.id('bank'), date: '2026-09-02', description: `Rent ${i}`,
        amountCents: -amount, currency, status: 'unmatched' });
      pairs.push({ entry, line, amount });
    }
    const steps = pairs.map(({ entry, line }) => ({ command: 'reconciliations.reconcile', input: { operations: [
      { id: line, type: 'updateBankLine', data: { status: 'matched', matchedTransactionId: entry } },
      { id: entry, type: 'updateTransaction', data: { isCleared: true } },
    ] } }));
    return { f, pairs, steps };
  }
  for (const currency of ['USD', 'JPY'] as const) {
    test(`${currency}: individually reviewed matches, partial acceptance and stale-retry refusal`, { timeout: 60_000 }, async t => {
      const { f, pairs, steps } = await setup(t, currency);
      const drafted = await f.change({ kind: 'add-batch', steps });
      assert.equal(drafted.steps.length, 12);
      assert.equal(new Set(drafted.steps.map(s => s.id)).size, 12);
      assert.ok(drafted.steps.every(s => s.state === 'pending'));
      for (const pair of pairs) {
        const overlay = await f.data(`bankLines/${pair.line}`, f.draft);
        const original = await f.data(`bankLines/${pair.line}`);
        assert.equal(overlay?.matchedTransactionId, pair.entry);
        assert.equal(overlay?.amountCents, -pair.amount);
        assert.equal(original?.status, 'unmatched');
        assert.notEqual((await f.data(`transactions/${pair.entry}`))?.isCleared, true);
      }
      // The first three, and only those three, are selected by the person.
      const ids = drafted.steps.slice(0, 3).map(s => s.id);
      const accepted = await f.change({ kind: 'accept', revision: drafted.revision, stepIds: ids });
      assert.equal(accepted.outcome, 'accepted');
      assert.deepEqual(accepted.accepted, ids);
      for (const [index, pair] of pairs.entries()) {
        const line = await f.data(`bankLines/${pair.line}`);
        assert.equal(line?.status, index < 3 ? 'matched' : 'unmatched');
        assert.equal(line?.matchedTransactionId, index < 3 ? pair.entry : undefined);
        assert.equal(line?.amountCents, -pair.amount);
        assert.equal(Boolean((await f.data(`transactions/${pair.entry}`))?.isCleared), index < 3);
      }
      const stale = await f.change({ kind: 'accept', revision: drafted.revision, stepIds: ids });
      assert.equal(stale.outcome, 'review-changed');
      assert.deepEqual(stale.accepted, []);
      assert.equal((await f.data(`bankLines/${pairs[3].line}`))?.status, 'unmatched');
      const rejected = await f.change({ kind: 'reject', revision: accepted.revision, stepIds: [drafted.steps[3].id] });
      assert.equal(rejected.steps.find(step => step.id === drafted.steps[3].id)?.state, 'rejected');
      assert.equal((await f.data(`bankLines/${pairs[3].line}`))?.status, 'unmatched');
    });
  }
  test('#1470 B15: a match edited to another entry clears that entry only, and one of another amount is refused', { timeout: 60_000 }, async t => {
    const { f, pairs, steps } = await setup(t, 'JPY');
    const other = f.id('entry-other');
    await live.doc(`transactions/${other}`).create({ workspaceId: f.workspaceId, uid: f.owner.uid, date: '2026-09-01', description: 'The right entry', type: 'journal', currency: 'JPY',
      totalAmountCents: pairs[0].amount, lines: [{ accountId: f.id('rent'), amountCents: pairs[0].amount }, { accountId: f.id('bank'), amountCents: -pairs[0].amount }] });
    const drafted = await f.change({ kind: 'add-batch', steps: steps.slice(0, 1) });
    const step = drafted.steps[0];
    const fields = matchFieldsOf(step.input);
    assert.deepEqual(fields, { bankLineId: pairs[0].line, transactionId: pairs[0].entry });
    await assert.rejects(f.change({ kind: 'edit', revision: drafted.revision, stepId: step.id, input: withMatchFields(step.input, { ...fields!, transactionId: pairs[5].entry }) }), /not the bank line's amount/);
    const edited = await f.change({ kind: 'edit', revision: drafted.revision, stepId: step.id, input: withMatchFields(step.input, { ...fields!, transactionId: other }) });
    const accepted = await f.change({ kind: 'accept', revision: edited.revision, stepIds: [step.id], confirmRechecked: [step.id] });
    assert.deepEqual(accepted.accepted, [step.id]);
    assert.equal((await f.data(`bankLines/${pairs[0].line}`))?.matchedTransactionId, other);
    assert.equal((await f.data(`transactions/${other}`))?.isCleared, true);
    assert.notEqual((await f.data(`transactions/${pairs[0].entry}`))?.isCleared, true, 'the entry that was proposed first is left alone');
  });

  test('all twelve reviewed matches can be accepted once, with no new ledger entries', { timeout: 60_000 }, async t => {
    const { f, pairs, steps } = await setup(t, 'JPY');
    const before = await f.count('transactions');
    const draft = await f.change({ kind: 'add-batch', steps });
    assert.equal(draft.steps.length, 12);
    for (const pair of pairs) assert.equal((await f.data(`bankLines/${pair.line}`))?.status, 'unmatched');
    const accepted = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(accepted.outcome, 'accepted');
    assert.equal(accepted.accepted.length, 12);
    for (const pair of pairs) {
      const line = await f.data(`bankLines/${pair.line}`);
      const entry = await f.data(`transactions/${pair.entry}`);
      assert.equal(line?.status, 'matched');
      assert.equal(line?.matchedTransactionId, pair.entry);
      assert.equal(line?.amountCents, -pair.amount);
      assert.equal(entry?.isCleared, true);
      assert.equal(entry?.totalAmountCents, pair.amount);
    }
    assert.equal(await f.count('transactions'), before, 'matching does not post a new entry');
    const retry = await f.change({ kind: 'accept', revision: draft.revision });
    assert.equal(retry.outcome, 'review-changed');
    assert.deepEqual(retry.accepted, []);
    assert.equal(await f.count('transactions'), before);
  });

  test('OpenAI-compatible wire carries twelve exact inputs to the sandbox and returns only draft status', { timeout: 60_000 }, async t => {
    const { f, pairs, steps } = await setup(t, 'USD');
    const requests: Array<{ tools?: Array<{ function: { name: string; parameters: Record<string, unknown> } }>; messages: Array<Record<string, unknown>> }> = [];
    const client = openAiCompatibleClient({ baseUrl: 'https://example.test/v1', fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));
      const message = requests.length === 1
        ? { content: null, tool_calls: [{ id: 'provider-call', function: { name: 'propose_batch', arguments: JSON.stringify({ steps }) } }] }
        : { content: 'Twelve matches are ready for review.' };
      return new Response(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch });
    const result = await runAssistantTurn({ client, model: 'test-model', systemPrompt: 'Draft only', question: 'Match these 12 bank lines', tools: [proposeBatchTool],
      callTool: async (name, args) => {
        assert.equal(name, 'propose_batch');
        assert.deepEqual(args, { steps });
        const draft = await f.change({ kind: 'add-batch', steps: args.steps as typeof steps });
        return { drafted: true, steps: draft.steps.map(step => ({ id: step.id, command: step.command, state: step.state })) };
      } });
    assert.equal(result.metric.ok, true);
    assert.equal(result.answer, 'Twelve matches are ready for review.');
    assert.equal(requests[0].tools?.[0].function.name, 'propose_batch');
    assert.equal(requests[0].tools?.[0].function.parameters.type, 'object');
    assert.deepEqual(requests[1].messages.map(m => m.role), ['system', 'user', 'assistant', 'tool']);
    const toolResponse = JSON.stringify(requests[1].messages.at(-1));
    assert.match(toolResponse, /drafted/);
    assert.doesNotMatch(toolResponse, /Rent 1|amountCents|matchedTransactionId/);
    assert.equal((await f.change({ kind: 'review' })).steps.length, 12);
    for (const pair of pairs) assert.equal((await f.data(`bankLines/${pair.line}`))?.status, 'unmatched');
  });

  test('a foreign line in the twelfth step refuses the entire batch', { timeout: 60_000 }, async t => {
    const { f, pairs, steps } = await setup(t, 'USD');
    const other = await sandboxFixture(live, t, { prefix: 'flo12other', tables: ['bankLines'] });
    const foreignLine = other.id('line');
    await live.doc(`bankLines/${foreignLine}`).create({ id: foreignLine, workspaceId: other.workspaceId, bankAccountId: other.id('bank'), date: '2026-09-02', amountCents: -1200, currency: 'USD', status: 'unmatched' });
    steps[11].input.operations[0].id = foreignLine;
    await assert.rejects(() => f.change({ kind: 'add-batch', steps }));
    assert.equal((await f.change({ kind: 'review' })).steps.length, 0);
    for (const pair of pairs) assert.equal((await f.data(`bankLines/${pair.line}`))?.status, 'unmatched');
    assert.equal((await other.data(`bankLines/${foreignLine}`))?.status, 'unmatched');
  });
});
