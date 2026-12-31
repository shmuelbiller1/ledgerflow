/**
 * #1470 E18/E19 (docs/PLAN.md §21): Flo records by itself inside the limits the owner set for it, with the same code as a
 * connected app. The real sandbox routes, turn handler and PostgreSQL; only the model's answers are scripted.
 */
import { after, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanupHost, scriptedModel, startAssistantFixture, type AssistantFixture } from './helpers/assistantTurnHarness';
import { setFloRecording } from '../server/services/floRecordingService';
import type { FloRecordingReport } from '../lib/floRecording';
import { floRecordingOn, floRecordingSwitch } from '../lib/floRecording';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);
type Step = { command: string; input: Record<string, unknown> };

describe('Flo records inside the owner’s limits (PostgreSQL)', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL' }, () => {
  const host = cleanupHost();
  let f: AssistantFixture; let steps: Step[] = []; let beforeSecondAnswer: (() => Promise<unknown>) | undefined; let asked = 0;

  beforeEach(async () => {
    asked = 0; beforeSecondAnswer = undefined;
    const model = scriptedModel(() => ++asked % 2 === 1 ? { functionCalls: [{ name: 'propose_batch', args: { steps } }] } : { text: 'It is in the draft.' });
    const client = { models: { generateContent: async (request: Record<string, unknown>) => {
      if (asked % 2 === 1) await beforeSecondAnswer?.();
      return model.client.models.generateContent(request as never);
    } } };
    f = await startAssistantFixture(host, { modelClient: () => client as never, turnRateLimit: (_req, _res, next) => next() });
  });
  after(() => host.run());

  const workspace = async () => (await f.live.doc(`workspaces/${f.workspaceId}`).get()).data() as Record<string, unknown>;
  const journal = (amountCents: number, description: string, date = '2026-11-20'): Step => ({ command: 'journal.create', input: { transaction: {
    workspaceId: f.workspaceId, date, description, lines: [{ accountId: f.bankId, amountCents }, { accountId: f.salesId, amountCents: -amountCents }] } } });
  const turn = async (list: Step[], uid = f.owner) => {
    steps = list;
    const answer = await f.turn('Record all of these entries, please.', uid);
    assert.equal(answer.status, 200, JSON.stringify(answer.json));
    return answer.json.recording as FloRecordingReport | undefined;
  };
  const entries = async () => (await f.live.collection('transactions').where('workspaceId', '==', f.workspaceId).get()).docs.map(doc => doc.data() as Record<string, unknown>);
  const allow = (input: Partial<Parameters<typeof setFloRecording>[3]> = {}) =>
    setFloRecording(f.live, f.workspaceId, { uid: f.owner }, { enabled: true, askAboveCents: 5000, ...input });

  test('off at the start; then the amount itself is recorded and one unit more waits, in dollars, yen and dinars', async () => {
    assert.equal(await turn([journal(100, 'Waits')]), undefined, 'with the switch off nothing is said or recorded');
    assert.equal((await entries()).length, 0);
    assert.equal(((await f.person('GET', `/${f.sandboxId}`)).json.steps as unknown[]).length, 1, 'the work is in the draft');
    for (const [index, currency] of ['USD', 'JPY', 'KWD'].entries()) {
      await f.live.doc(`workspaces/${f.workspaceId}`).update({ currency, baseCurrency: currency });
      if (index) assert.equal(floRecordingOn(await workspace()), null, 'an amount set in another currency says nothing');
      await allow();
      const report = await turn([journal(5000, `At the limit ${currency}`), journal(5001, `Above ${currency}`)]);
      assert.equal(report?.recorded.length, 1, JSON.stringify(report));
      assert.deepEqual(report?.waiting.map(row => [row.code, row.group]), [['amount', 'bankEntries']]);
      const saved = (await entries()).filter(entry => String(entry.description).endsWith(currency));
      assert.deepEqual(saved.map(entry => entry.description), [`At the limit ${currency}`]);
      const origin = saved[0]!.entryOrigin as Record<string, unknown>;
      assert.deepEqual([origin.via, origin.switchedOnBy, origin.app], ['flo_record', f.owner, undefined]);
    }
  });

  test('what Flo recorded alone is nobody’s choice: it is not learned from, and the audit page shows it as Flo’s', async () => {
    await allow();
    await turn([journal(4000, 'Learn nothing')]);
    const { rows } = await f.live.pool.query('select count(*)::int as n from assistant."rememberedDecisions" where workspace_id = $1', [f.workspaceId]);
    assert.equal(rows[0].n, 0);
    const { whoDidWhat } = await import('../server/services/whoDidWhatService');
    const page = await whoDidWhat(f.live, f.workspaceId, { who: 'flo' });
    const row = page.rows.find(item => item.text.includes('Learn nothing'));
    assert.ok(row, JSON.stringify(page.rows));
    assert.equal(row.yes, undefined, 'no person is shown as having said yes');
  });

  test('kinds: new vendors wait until that kind is on, then the vendor and its bill are recorded together', async () => {
    await f.live.doc(`chartAccounts/${f.workspaceId}-exp`).create({ id: `${f.workspaceId}-exp`, workspaceId: f.workspaceId, name: 'Supplies', type: 'expense', category: 'Expense' });
    await f.live.doc(`chartAccounts/${f.workspaceId}-ap`).create({ id: `${f.workspaceId}-ap`, workspaceId: f.workspaceId, name: 'Accounts Payable', code: '2000', type: 'liability', category: 'Accounts Payable', subtype: 'accounts_payable' });
    await allow();
    const vendor = (id: string, more: Record<string, unknown> = {}): Step => ({ command: 'vendor.create', input: { vendor: { id, name: `Vendor ${id}`, email: 'hello@orchid.test', ...more } } });
    const first = await turn([vendor(`${f.workspaceId}-v1`)]);
    assert.deepEqual([first?.recorded.length, first?.waiting.map(row => [row.code, row.group])], [0, [['kind_off', 'parties']]]);
    await allow({ groups: ['parties', 'bills'] });
    const bank = await turn([vendor(`${f.workspaceId}-v2`, { bankDetails: { accountNumber: '12345678' } })]);
    assert.equal(bank?.recorded.length, 0, 'bank details never record alone');
    const id = `${f.workspaceId}-v3`;
    const both = await turn([vendor(id), { command: 'bill.create', input: { bill: { vendorId: id, vendorName: `Vendor ${id}`, date: '2026-11-20', amountCents: 3000, status: 'approved', dueDate: '2026-12-20',
      items: [{ description: 'Paper', accountId: `${f.workspaceId}-exp`, amountCents: 3000 }] } } }]);
    assert.equal(both?.recorded.length, 2, JSON.stringify(both));
    const bills = (await f.live.collection('bills').where('workspaceId', '==', f.workspaceId).get()).docs.map(doc => doc.data());
    assert.deepEqual(bills.map(bill => bill.vendorId), [id]);
    assert.equal((await turn([journal(100, 'Kind switched off')]))?.waiting[0]?.code, 'kind_off');
  });

  test('the total of a day, a month closed for bookkeepers, and an owner who is no longer one', async () => {
    await allow({ askAbovePerDayCents: 6000 });
    const day = await turn([journal(4000, 'First'), journal(3000, 'Second')]);
    assert.deepEqual([day?.recorded.length, day?.waiting.map(row => row.code)], [1, ['day_total']]);
    assert.equal(floRecordingSwitch(await workspace()).daily?.acceptedCents, 4000);
    assert.equal((await turn([journal(2000, 'Fills the day')]))?.recorded.length, 1);
    assert.equal(floRecordingSwitch(await workspace()).daily?.acceptedCents, 6000);
    await allow({ askAbovePerDayCents: null });
    await f.live.doc(`workspaces/${f.workspaceId}`).update({ softLockDate: '2026-10-31' });
    const closed = await turn([journal(100, 'Closed month', '2026-10-15')]);
    assert.deepEqual([closed?.recorded.length, closed?.waiting.map(row => row.code)], [0, ['rule']]);
    await f.live.doc(`workspaces/${f.workspaceId}`).update({ uid: f.teammate, roles: { [f.owner]: 'bookkeeper', [f.teammate]: 'owner' } });
    assert.equal(await turn([journal(100, 'Former owner’s switch')]), undefined);
  });

  test('switched off while Flo is answering: nothing is recorded; a person who may not record gets no recording either', async () => {
    await allow();
    beforeSecondAnswer = () => setFloRecording(f.live, f.workspaceId, { uid: f.owner }, { enabled: false });
    assert.equal(await turn([journal(100, 'Too late')]), undefined);
    assert.equal((await entries()).length, 0);
    assert.equal(((await f.person('GET', `/${f.sandboxId}`)).json.steps as unknown[]).length, 1, 'the work waits in the draft');
    await assert.rejects(setFloRecording(f.live, f.workspaceId, { uid: f.teammate }, { enabled: true, askAboveCents: 1 }), { status: 403 });
  });
});
