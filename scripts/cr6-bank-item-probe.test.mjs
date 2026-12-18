import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { probeBankItems } from './cr6-bank-item-probe.mjs';

test('bank Item probe counts local duplicates and missing identities without disclosing secrets or other tenants', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL required' }, async t => {
  const url = new URL(process.env.LF_TEST_DATABASE_URL);
  if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname)) throw new Error('Requires a disposable local database');
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  const ws = `cr6-bank-${randomUUID()}`, other = `cr6-bank-other-${randomUUID()}`;
  t.after(async () => { await client.query('delete from public.banks where workspace_id = any($1)', [[ws, other]]); await client.end(); });
  for (const [id, workspaceId, item_id, status] of [
    ['one', ws, 'secret-item-1', 'active'], ['two', ws, 'secret-item-1', 'login_required'],
    ['three', ws, 'secret-item-2', 'active'], ['four', ws, null, 'legacy'], ['five', ws, '', null],
    ['other', other, 'secret-other-item', 'active'],
  ]) await client.query('insert into public.banks(id, data) values($1, $2)', [`${ws}-${id}`, { workspaceId, item_id, status, access_token: 'secret-token', institutionName: 'secret-bank' }]);
  await client.query('insert into public.banks(id, data) values($1, $2)', [`${ws}-missing`, { workspaceId: ws, status: 'active' }]);
  const report = await probeBankItems(client, ws);
  assert.deepEqual({ localRows: report.localRows, activeRows: report.activeRows, loginRequiredRows: report.loginRequiredRows,
    otherStatusRows: report.otherStatusRows, missingItemRows: report.missingItemRows, distinctLocalItems: report.distinctLocalItems },
  { localRows: '6', activeRows: '3', loginRequiredRows: '1', otherStatusRows: '2', missingItemRows: '3', distinctLocalItems: '2' });
  assert.doesNotMatch(JSON.stringify(report), /secret|cr6-bank-/);
  assert.equal((await client.query('select count(*)::int as n from public.banks where workspace_id = $1', [ws])).rows[0].n, 6);
  await assert.rejects(probeBankItems(client, ''));
});
