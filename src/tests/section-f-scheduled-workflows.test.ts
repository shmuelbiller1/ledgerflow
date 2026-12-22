/** Section F F07/H08: the four scheduled workflows are read-only, opt-in and deliver in-app notices. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runDailyBankMatchingWorkflow, runDailyMonthEndWorkflow, runDailyReceiptWorkflow, runDailyUtilityBillsWorkflow,
} from '../server/services/scheduledWorkflows';
import { BACKGROUND_JOBS } from '../server/jobs/jobRegistry';
import { DAILY_JOBS } from '../lib/jobSchedule';

type Row = Record<string, unknown>;
type Store = Record<string, Row[]>;

function fakeDb(store: Store) {
  const writes: Array<{ collection: string; id: string; row: Row }> = [];
  const reads: string[] = [];
  const notificationRows = new Map<string, Row>();
  const query = (name: string, rows: Row[]) => {
    let limit = Infinity;
    let filtered = rows;
    const chain = {
      where(field: string, _op: string, value: unknown) {
        filtered = filtered.filter(row => row[field] === value);
        return chain;
      },
      limit(n: number) { limit = n; return chain; },
      async get() {
        reads.push(name);
        return { docs: filtered.slice(0, limit).map(row => ({ id: String(row.id), data: () => row })) };
      },
    };
    return chain;
  };
  const db = {
    collection(name: string) {
      const rows = store[name] || [];
      return {
        ...query(name, rows),
        doc(id: string) {
          return {
            async get() {
              if (name === 'users') return { exists: rows.some(row => row.id === id), data: () => rows.find(row => row.id === id) };
              return { exists: false, data: () => undefined };
            },
            async create(row: Row) {
              if (name === 'notifications') {
                if (notificationRows.has(id)) throw Object.assign(new Error('exists'), { code: 6 });
                notificationRows.set(id, row);
                writes.push({ collection: name, id, row });
                return;
              }
              (store[name] ||= []).push({ ...row, id });
              writes.push({ collection: name, id, row });
            },
          };
        },
      };
    },
    tableSource(name: string) { return `public.${name}`; },
    async readRows(sql: string, params: unknown[]) {
      if (!sql.includes('documents')) throw new Error('unexpected readonly query');
      reads.push('documents');
      const workspaceId = String(params[0]);
      const cap = Number(params[1]);
      const rows = (store.documents || [])
        .filter(row => row.workspaceId === workspaceId && row.fileUrl && (!row.linkedCollection || !row.linkedId))
        .sort((a, b) => String(a.id).localeCompare(String(b.id)))
        .slice(0, cap);
      return rows.map(row => ({ id: String(row.id), name: (row.name as string) ?? null, createdAt: (row.createdAt as string) ?? null }));
    },
  };
  return { db: db as never, writes, reads, notificationRows };
}

const workspaces: Row[] = [
  { id: 'ws_on', uid: 'u_owner', roles: { u_owner: 'owner', u_viewer: 'viewer' }, currency: 'USD',
    scheduledWorkflows: { utilityBills: { enabled: true }, bankMatching: { enabled: true }, receiptProcessing: { enabled: true }, monthEndChecklist: { enabled: true } },
    closeSteps: [{ id: 'cs_monthly', title: 'Reconcile bank accounts', frequency: 'monthly' }, { id: 'cs_quarterly', title: 'Review VAT return', frequency: 'quarterly' }],
    lockDate: '2026-11-30' },
  { id: 'ws_off', uid: 'u_other', currency: 'USD', lockDate: null },
  { id: 'ws_locked', uid: 'u_locked', currency: 'USD', scheduledWorkflows: { monthEndChecklist: { enabled: true } }, lockDate: '2027-01-31' },
];

test('Section F F07/H08: all four scheduled workflows are registered once and in the same schedule order', () => {
  const ids = ['utilityBills', 'bankMatching', 'receiptProcessing', 'monthEndChecklist'];
  for (const id of ids) {
    assert.equal(BACKGROUND_JOBS.filter(job => job.id === id).length, 1, id);
    assert.equal(DAILY_JOBS.filter(job => job.id === id).length, 1, id);
    assert.equal(DAILY_JOBS.findIndex(job => job.id === id), BACKGROUND_JOBS.findIndex(job => job.id === id), id);
  }
});

test('Section F F07: utility bills workflow is read-only, opt-in, delivers once and never reads an opted-out workspace', async () => {
  const store: Store = {
    workspaces,
    users: [{ id: 'u_owner', notificationPrefs: {} }],
    bills: [
      { id: 'b1', workspaceId: 'ws_on', vendorName: 'City Electric', dueDate: '2026-12-24', amountCents: 12000, currency: 'USD', status: 'draft' },
      { id: 'b2', workspaceId: 'ws_on', vendorName: 'Water Co', dueDate: '2026-12-20', amountCents: 8000, currency: 'USD', status: 'draft' },
      { id: 'b3', workspaceId: 'ws_on', vendorName: 'Office Rent', dueDate: '2026-12-23', amountCents: 90000, currency: 'USD', status: 'draft' },
      { id: 'b4', workspaceId: 'ws_off', vendorName: 'City Electric', dueDate: '2026-12-24', amountCents: 12000, currency: 'USD', status: 'draft' },
    ],
  };
  const f = fakeDb(store);
  const first = await runDailyUtilityBillsWorkflow(f.db, { today: '2026-12-22' });
  assert.deepEqual(first, { workspaces: 1, proposals: 2, skipped: 1, notified: 1 });
  assert.deepEqual(f.writes.map(row => row.collection), ['notifications'], 'only an in-app notice is written');
  const notice = f.writes[0].row;
  assert.equal(notice.kind, 'workflow.ready');
  assert.equal(notice.uid, 'u_owner');
  assert.equal(notice.linkTab, 'sandbox-review');
  assert.match(String(notice.message), /Nothing was posted, paid, filed or emailed/);
  assert.ok(!('to' in notice) && !('email' in notice), 'no email is sent');

  const second = await runDailyUtilityBillsWorkflow(f.db, { today: '2026-12-22' });
  assert.equal(second.notified, 0, 'the same day is not delivered twice');
  assert.equal(f.notificationRows.size, 1);
});

test('Section F F07: bank matching finds amount matches, ignores matched lines, and never posts', async () => {
  const store: Store = {
    workspaces,
    users: [{ id: 'u_owner', notificationPrefs: {} }],
    bankLines: [
      { id: 'bl1', workspaceId: 'ws_on', date: '2026-12-21', description: 'Acme payment', amountCents: 12000, currency: 'USD', status: 'pending' },
      { id: 'bl2', workspaceId: 'ws_on', date: '2026-12-21', description: 'Vendor payment', amountCents: -5000, currency: 'USD', status: 'pending' },
      { id: 'bl3', workspaceId: 'ws_on', date: '2026-12-21', description: 'Already matched', amountCents: 12000, currency: 'USD', status: 'matched', matchedTransactionId: 'tx1' },
      { id: 'bl4', workspaceId: 'ws_on', date: '2026-12-21', description: 'No candidate', amountCents: 777, currency: 'USD', status: 'pending' },
    ],
    invoices: [{ id: 'inv1', workspaceId: 'ws_on', status: 'sent', totalAmountCents: 12000, amountPaidCents: 0, currency: 'USD' }],
    bills: [{ id: 'bill1', workspaceId: 'ws_on', status: 'approved', totalAmountCents: 5000, amountPaidCents: 0, currency: 'USD' }],
  };
  const f = fakeDb(store);
  const result = await runDailyBankMatchingWorkflow(f.db, { today: '2026-12-22' });
  assert.deepEqual(result, { workspaces: 1, proposals: 2, skipped: 2, notified: 1 });
  assert.deepEqual(f.writes.map(row => row.collection), ['notifications']);
  assert.ok(!f.reads.includes('transactions') && !f.writes.some(row => row.collection === 'transactions'));
});

test('Section F F07: receipt workflow lists only unlinked receipt files and writes only the notice', async () => {
  const store: Store = {
    workspaces,
    users: [{ id: 'u_owner', notificationPrefs: {} }],
    documents: [
      { id: 'd1', workspaceId: 'ws_on', name: 'receipt-a.pdf', fileUrl: 'https://files.example/a', createdAt: '2026-12-20T00:00:00Z' },
      { id: 'd2', workspaceId: 'ws_on', name: 'receipt-b.pdf', fileUrl: 'https://files.example/b', createdAt: '2026-12-21T00:00:00Z' },
      { id: 'd3', workspaceId: 'ws_on', name: 'linked.pdf', fileUrl: 'https://files.example/c', linkedCollection: 'bills', linkedId: 'bill1' },
      { id: 'd4', workspaceId: 'ws_on', name: 'empty-name.pdf' },
    ],
  };
  const f = fakeDb(store);
  const result = await runDailyReceiptWorkflow(f.db, { today: '2026-12-22' });
  assert.deepEqual(result, { workspaces: 1, proposals: 2, skipped: 0, notified: 1 });
  assert.ok(f.reads.includes('documents'));
  assert.deepEqual(f.writes.map(row => row.collection), ['notifications']);
});

test('Section F F07: month-end checklist lists last month and due steps, skips a locked month, and posts nothing', async () => {
  const store: Store = { workspaces, users: [{ id: 'u_owner', notificationPrefs: {} }, { id: 'u_locked', notificationPrefs: {} }] };
  const f = fakeDb(store);
  const result = await runDailyMonthEndWorkflow(f.db, { today: '2027-01-05' });
  assert.deepEqual(result, { workspaces: 2, proposals: 3, skipped: 1, notified: 1 });
  assert.deepEqual(f.writes.map(row => row.collection), ['notifications']);
  assert.match(String(f.writes[0].row.message), /Close 2026-12/);
  assert.match(String(f.writes[0].row.message), /Reconcile bank accounts/);
});
