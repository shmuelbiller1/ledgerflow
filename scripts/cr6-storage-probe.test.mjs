import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { probeStorage } from './cr6-storage-probe.mjs';

const url = process.env.LF_TEST_DATABASE_URL;
test('read-only workspace storage probe counts JSON payloads and inline URLs without another workspace', { skip: !url && 'LF_TEST_DATABASE_URL required' }, async t => {
  if (!['localhost', '127.0.0.1', '::1'].includes(new URL(url).hostname)) throw new Error('Requires a disposable loopback database');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const id = `cr6-${randomUUID()}`;
  const other = `cr6-${randomUUID()}`;
  t.after(async () => {
    await client.query('delete from public.documents where workspace_id = any($1)', [[id, other]]);
    await client.query('delete from public.workspaces where id = any($1)', [[id, other]]);
    await client.end();
  });
  await client.query('insert into public.workspaces(id, data) values ($1, $2), ($3, $4)', [id, { name: 'First' }, other, { name: 'Other' }]);
  const inline = 'data:application/pdf;base64,SGVsbG8=';
  for (const [key, workspaceId, fileUrl] of [['one', id, inline], ['two', id, 'https://example.test/a.pdf'], ['other', other, 'data:application/pdf;base64,AAAA']]) {
    const docId = `${workspaceId}-${key}`;
    await client.query('insert into public.documents(id, data) values($1, $2)', [docId, { id: docId, workspaceId, fileUrl }]);
  }
  const before = await client.query('select data from public.documents where workspace_id = $1 order by id', [id]);
  const report = await probeStorage(client, id, ['documents']);
  const d = report.measurements[0];
  assert.equal(d.rows, '2');
  assert.equal(d.inlineDataUrlRows, '1');
  assert.equal(d.inlineDataUrlBytes, String(Buffer.byteLength(inline)));
  assert.ok(BigInt(d.jsonbDatumBytes) > 0n);
  assert.ok(BigInt(d.serializedJsonBytes) > BigInt(d.inlineDataUrlBytes));
  assert.doesNotMatch(JSON.stringify(report), /SGVsbG8|example\.test|cr6-/);
  const full = await probeStorage(client, id);
  assert.deepEqual(full.measurements.find(row => row.table === 'documents'), d, 'full discovery includes the same isolated document measurement');
  assert.equal(full.measurements.find(row => row.table === 'workspaces')?.rows, '1', 'workspace row is scoped by its ID');
  assert.equal(full.measurements.filter(row => row.rows !== '0').length, 2);
  assert.deepEqual((await client.query('select data from public.documents where workspace_id = $1 order by id', [id])).rows, before.rows);
  await assert.rejects(probeStorage(client, id, ['documents; drop table public.documents']));
  assert.equal((await client.query('select count(*)::int as n from public.documents where workspace_id = $1', [id])).rows[0].n, 2);
});
