/**
 * ARCH-2 step 3 on the real database: `transaction_lines` is a copy of every ledger line, and it says the same as the
 * program about each line's amount and labels, however the labels were written. The rows cover every place a label can
 * stand (the map, the older field, a tag, the whole entry) with every one that could win over it, for both.
 * Worked by hand: 7.00 for House 1 in the map, 2.00 in the older field and 1.00 by the entry is 10.00 in either.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import type { Firestore } from '../server/db/firestore';
import { storedLineDimension } from '../lib/dimensionUtils';
import { ledgerWrite } from '../server/services/ledgerDoor';
import type { Transaction, TransactionLine } from '../types';

const url = process.env.LF_TEST_DATABASE_URL;
const AXES = ['class', 'location', 'project', 'department', 'fund'] as const;
type Over = Record<string, unknown>;

describe('one answer for a line\'s labels (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `one-label-${crypto.randomUUID()}`;
  let db: Firestore;
  const entry = (id: string, lines: Over[], over: Over = {}) => ({
    id: `${ws}-${id}`, uid: 'owner', workspaceId: ws, date: '2026-11-05', description: id, currency: 'USD', status: 'completed', type: 'actual',
    totalAmountCents: 1000, lines, ...over,
  });
  /** As it stood in the database before the door kept one copy. */
  const raw = (id: string, lines: Over[], over: Over = {}) => { const e = entry(id, lines, over); return db.doc(`transactions/${e.id}`).set(e); };
  const copies = async () => (await db.pool.query(
    'select t.id, t.data, l.line_idx, l.amount_cents::int as cents, l.project_id, l.dimensions from public.transactions t join public.transaction_lines l on l.transaction_id = t.id where t.workspace_id = $1 order by t.id, l.line_idx', [ws],
  )).rows as Array<{ id: string; data: Transaction; line_idx: number; cents: number; project_id: string | null; dimensions: Record<string, string> }>;

  before(async () => {
    process.env.DATABASE_URL = url;
    db = (await import('../server/db/firestore')).getDb();
    await db.doc(`workspaces/${ws}`).set({ uid: 'owner', name: 'Alder & Quill', members: ['owner'], roles: { owner: 'owner' }, currency: 'USD' });
  });
  after(async () => {
    await db.pool.query('delete from public.transactions where workspace_id = $1', [ws]);
    await db.pool.query('delete from public.workspaces where id = $1', [ws]);
    await db.terminate();
  });

  test('every place a label can stand, with every one that could win over it', async () => {
    // one bit for each place: the map, the older field, the line's tag, the entry's tag, the entry's map, the entry's id
    await Promise.all(Array.from({ length: 64 }, (_, bits) => {
      const has = (n: number) => (bits >> n) & 1;
      const each = (value: string) => Object.fromEntries(AXES.map(axis => [axis, `${value}-${axis}`]));
      const line: Over = {
        accountId: 'cost', amountCents: 1000,
        ...(has(0) ? { dimensions: each('map') } : {}),
        ...(has(1) ? { class: 'old-class', location: 'old-location', project: 'old-project', department: 'old-department' } : {}),
        ...(has(2) ? { tags: ['plain', ...AXES.map(axis => ` ${axis.toUpperCase()} : tag-${axis} `)] } : {}),
      };
      return raw(`all-${bits}`, [line, { accountId: 'bank', amountCents: -1000 }], {
        ...(has(3) ? { tags: AXES.map(axis => `${axis}:entry-tag-${axis}`) } : {}),
        ...(has(4) ? { dimensions: each('entry') } : {}),
        ...(has(5) ? { projectId: 'id-project', classId: 'id-class', locationId: 'id-location' } : {}),
      });
    }));
    await raw('blank', [{ accountId: 'cost', amountCents: 1000, project: ' ', dimensions: { class: '', fund: 'F1' } }, { accountId: 'bank', amountCents: -1000, class: 'Unassigned' }]);
    const none = (value: string | null | undefined) => (!value || !value.trim() || value === 'Unassigned' ? null : value);
    const rows = await copies();
    assert.equal(rows.length, 65 * 2);
    for (const row of rows) {
      const line = row.data.lines[row.line_idx] as TransactionLine;
      for (const axis of AXES) assert.equal(row.dimensions[axis] ?? null, none(storedLineDimension(line, row.data, axis)), `${row.id} line ${row.line_idx}: ${axis}`);
      assert.equal(row.project_id, none(storedLineDimension(line, row.data, 'project')), `${row.id}: project_id`);
      assert.equal(row.cents, line.amountCents);
    }
  });

  test('the ledger door stores one copy, and both add up to the figure worked by hand', async () => {
    await db.pool.query('delete from public.transactions where workspace_id = $1', [ws]);
    const save = (id: string, lines: Over[], over: Over = {}) => { const e = entry(id, lines, { totalAmountCents: lines[0].amountCents, ...over }); return ledgerWrite(null, db.doc(`transactions/${e.id}`), e); };
    await save('map', [{ accountId: 'cost', amountCents: 700, project: 'another', dimensions: { project: 'H1' } }, { accountId: 'bank', amountCents: -700 }]);
    await save('field', [{ accountId: 'cost', amountCents: 200, project: 'H1', department: 'Ops' }, { accountId: 'bank', amountCents: -200 }]);
    await save('entry', [{ accountId: 'cost', amountCents: 100 }, { accountId: 'bank', amountCents: -100, project: 'H2' }], { projectId: 'H1' });
    const rows = await copies();
    for (const row of rows) for (const field of ['class', 'location', 'project', 'department']) assert.equal(field in row.data.lines[row.line_idx], false, `${row.id} keeps ${field}`);
    const total = (ofProject: (row: typeof rows[number]) => string | null) => rows.filter(row => ofProject(row) === 'H1').reduce((sum, row) => sum + row.cents, 0);
    assert.equal(total(row => row.project_id), 1000);
    assert.equal(total(row => storedLineDimension(row.data.lines[row.line_idx], row.data, 'project')), 1000);
    assert.equal(rows.find(row => row.id.endsWith('-field') && row.cents === 200)?.dimensions.department, 'Ops');
  });
});
