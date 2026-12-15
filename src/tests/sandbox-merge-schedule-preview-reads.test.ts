import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { assistantToolsFor } from '../server/services/assistantCatalog';
import { startAssistantFixture } from './helpers/assistantTurnHarness';

/**
 * FLO-15: the two read-only previews that are exposed as assistant read tools (not admitted as draft
 * steps) — account.mergepreview and reportschedule.preview. These tests pin: the tool answers from the
 * sandbox handle, the account-merge preview changes nothing in the live books, the merge preview refuses
 * a non-owner/accountant (the service's CLOSE_ROLES check), invalid input is refused at the door, and the
 * schedule preview returns only the bounded period/subject/attachments (no rendered body, nothing sent).
 * The two previews are advertised only for questions about their subject, so a neutral catalog keeps the
 * always-on read tools and the same cached prefix.
 */
describe('FLO-15 merge/schedule preview read tools (PostgreSQL)', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  test('account_mergepreview answers from the sandbox and changes nothing in the live books', { timeout: 30_000 }, async t => {
    const f = await startAssistantFixture(t);
    // A transaction that names the `from` account, so the preview counts it as a row the merge would move.
    await f.live.doc(`transactions/${f.workspaceId}-tx`).create({
      workspaceId: f.workspaceId, date: '2026-03-01', status: 'completed',
      lines: [{ accountId: f.bankId, amountCents: 1000 }, { accountId: f.arId, amountCents: -1000 }],
    });
    const before = await f.fingerprint();
    const res = await f.assistantCall('POST', '/tools/account_mergepreview', { fromId: f.bankId, intoId: f.arId });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const preview = res.json as { from: string; into: string; changes: Record<string, number>; total: number };
    assert.equal(preview.from, 'Bank');
    assert.equal(preview.into, 'Receivables');
    assert.ok((preview.changes.transactions ?? 0) >= 1, `transactions should be counted: ${JSON.stringify(preview)}`);
    assert.ok(preview.total >= 1, `total should count the moved rows: ${JSON.stringify(preview)}`);
    // The preview is read-only: the live books are byte-for-byte unchanged.
    assert.deepEqual(await f.fingerprint(), before, 'the merge preview must not write to the live books');
  });

  test('account_mergepreview refuses a bookkeeper (the service CLOSE_ROLES check)', { timeout: 30_000 }, async t => {
    const f = await startAssistantFixture(t);
    // A second sandbox opened by the bookkeeper: write access, but not in the service's CLOSE_ROLES.
    const opened = await f.person('POST', '', undefined, { 'x-test-uid': f.teammate });
    assert.equal(opened.status, 201, JSON.stringify(opened.json));
    const sandbox = opened.json.sandbox as { id: string };
    const token = (opened.json.assistant as { token: string }).token;
    const res = await f.call('POST', `/api/v1/sandboxes/${sandbox.id}/tools/account_mergepreview`,
      { fromId: f.bankId, intoId: f.arId }, { authorization: `Bearer ${token}` });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal((res.json as { code?: string }).code, 'ACCOUNT_MERGE_PREVIEW_REFUSED');
  });

  test('account_mergepreview refuses invalid input at the door', { timeout: 30_000 }, async t => {
    const f = await startAssistantFixture(t);
    const res = await f.assistantCall('POST', '/tools/account_mergepreview', { fromId: f.bankId });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal((res.json as { code?: string }).code, 'INVALID_INPUT');
  });

  test('reportschedule_preview returns the bounded period, subject and attachments (nothing sent)', { timeout: 30_000 }, async t => {
    const f = await startAssistantFixture(t);
    const before = await f.fingerprint();
    const res = await f.assistantCall('POST', '/tools/reportschedule_preview', { report: 'profit-and-loss', frequency: 'monthly' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const preview = res.json as { period: unknown; subject: string; attachments: string[] };
    assert.ok(preview.period && typeof preview.period === 'object', `period is returned: ${JSON.stringify(preview)}`);
    assert.equal(typeof preview.subject, 'string');
    assert.ok(Array.isArray(preview.attachments));
    // No rendered email body is returned, and nothing is written to the books.
    assert.equal(Object.prototype.hasOwnProperty.call(res.json, 'html'), false, 'the rendered body is not exposed');
    assert.deepEqual(await f.fingerprint(), before, 'the schedule preview must not write to the books');
  });

  test('reportschedule_preview refuses an invalid report at the door', { timeout: 30_000 }, async t => {
    const f = await startAssistantFixture(t);
    const res = await f.assistantCall('POST', '/tools/reportschedule_preview', { report: 'not-a-report', frequency: 'monthly' });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal((res.json as { code?: string }).code, 'INVALID_INPUT');
  });

  test('the two previews are advertised only for questions about their subject', { timeout: 30_000 }, async t => {
    const f = await startAssistantFixture(t);
    // The default (neutral) catalog offers the always-on reads, not the two previews.
    const tools = await f.assistantCall('GET', '/tools');
    assert.equal(tools.status, 200, JSON.stringify(tools.json));
    const names = ((tools.json.tools as Array<{ functionDeclarations?: Array<{ name: string }> }>)[0]?.functionDeclarations ?? [])
      .map(tool => tool.name);
    assert.ok(names.includes('run_report'), `the always-on reads are offered: ${names.join(', ')}`);
    assert.ok(!names.includes('account_mergepreview'), 'a neutral catalog does not offer the merge preview');
    assert.ok(!names.includes('reportschedule_preview'), 'a neutral catalog does not offer the schedule preview');

    // A question about the subject offers the matching preview; a neutral one offers neither.
    const commands = commandRegistry.list();
    const offered = (q: string) => assistantToolsFor(commands, q)[0].functionDeclarations.map(tool => tool.name);
    assert.ok(offered('Merge the old bank account into receivables').includes('account_mergepreview'),
      'a merge question offers the merge preview');
    assert.ok(offered('Schedule a monthly profit-and-loss report').includes('reportschedule_preview'),
      'a schedule question offers the schedule preview');
    const neutral = offered('What is my cash balance?');
    assert.ok(!neutral.includes('account_mergepreview'), 'a neutral question does not offer the merge preview');
    assert.ok(!neutral.includes('reportschedule_preview'), 'a neutral question does not offer the schedule preview');
  });
});
