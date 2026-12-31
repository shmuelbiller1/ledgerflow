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

function fakeDb(store: Store, options: { fail?: (table: string, workspaceId: string) => boolean } = {}) {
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
      const table = /from public\.(\w+)/.exec(sql)?.[1];
      if (!table) throw new Error('unexpected readonly query');
      reads.push(table);
      const workspaceId = String(params[0]);
      const cap = Number(params[1]);
      if (options.fail?.(table, workspaceId)) throw new Error(`read failed: ${table}`);
      if (table === 'documents') {
        const rows = (store.documents || [])
          .filter(row => row.workspaceId === workspaceId && row.fileUrl && (!row.linkedCollection || !row.linkedId))
          .sort((a, b) => String(a.id).localeCompare(String(b.id)))
          .slice(0, cap);
        return rows.map(row => ({ id: String(row.id), name: (row.name as string) ?? null, createdAt: (row.createdAt as string) ?? null }));
      }
      let rows = (store[table] || []).filter(row => row.workspaceId === workspaceId);
      if (table === 'bankLines') rows = rows.filter(row => String(row.status || 'pending') === 'pending' && !row.matchedTransactionId);
      else if (table === 'bills' && sql.includes("dueDate")) rows = rows.filter(row => !['paid', 'void', 'cancelled', 'deleted'].includes(String(row.status || 'draft').toLowerCase()) && row.dueDate && String(row.dueDate) <= String(params[2]));
      else if (table === 'bills' || table === 'invoices') rows = rows.filter(row => !['draft', 'void', 'cancelled', 'rejected', 'paid'].includes(String(row.status || '').toLowerCase()));
      rows = [...rows].sort((a, b) => String(a.id).localeCompare(String(b.id))).slice(0, cap);
      return rows.map(row => ({ id: String(row.id), data: row }));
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
  assert.deepEqual(first, { workspaces: 1, proposals: 2, skipped: 1, notified: 1, errors: 0, truncated: 0 });
  assert.deepEqual(f.writes.map(row => row.collection), ['notifications'], 'only an in-app notice is written');
  const notice = f.writes[0].row;
  assert.equal(notice.kind, 'workflow.ready');
  assert.equal(notice.uid, 'u_owner');
  assert.equal(notice.linkTab, 'sandbox-review');
  assert.match(String(notice.message), /Nothing was posted, paid, filed or emailed/);
  assert.ok(!('to' in notice) && !('email' in notice), 'no email is sent');

  store.bills = [...store.bills].reverse();
  const second = await runDailyUtilityBillsWorkflow(f.db, { today: '2026-12-23' });
  assert.equal(second.notified, 0, 'the same items are not delivered again on a later day');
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
    invoices: [{ id: 'inv1', workspaceId: 'ws_on', status: 'sent', amountCents: 15000, amountPaidCents: 3000, currency: 'USD' }],
    bills: [{ id: 'bill1', workspaceId: 'ws_on', status: 'approved', amountCents: 8000, amountPaidCents: 2000, depositCents: 1000, currency: 'USD' }],
  };
  const f = fakeDb(store);
  const result = await runDailyBankMatchingWorkflow(f.db, { today: '2026-12-22' });
  assert.deepEqual(result, { workspaces: 1, proposals: 2, skipped: 1, notified: 1, errors: 0, truncated: 0 });
  assert.deepEqual(f.writes.map(row => row.collection), ['notifications']);
  assert.match(String(f.writes[0].row.message), /found 2 \(ready to record: 0, to check: 2\)/, 'neither line says who paid');
  assert.equal(f.writes[0].row.linkTab, 'reconciliation', 'the notice opens the bank page, where they are listed');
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
  assert.deepEqual(result, { workspaces: 1, proposals: 2, skipped: 0, notified: 1, errors: 0, truncated: 0 });
  assert.ok(f.reads.includes('documents'));
  assert.deepEqual(f.writes.map(row => row.collection), ['notifications']);
});

test('Section F F07: month-end checklist lists last month and due steps, skips a locked month, and posts nothing', async () => {
  const store: Store = { workspaces, users: [{ id: 'u_owner', notificationPrefs: {} }, { id: 'u_locked', notificationPrefs: {} }] };
  const f = fakeDb(store);
  const result = await runDailyMonthEndWorkflow(f.db, { today: '2027-01-05' });
  assert.deepEqual(result, { workspaces: 2, proposals: 3, skipped: 1, notified: 1, errors: 0, truncated: 0 });
  assert.deepEqual(f.writes.map(row => row.collection), ['notifications']);
  assert.match(String(f.writes[0].row.message), /Close 2026-12/);
  assert.match(String(f.writes[0].row.message), /Reconcile bank accounts/);
});

test('Section F F07: bank matching skips unknown or mismatched currencies and uses the bank account currency', async () => {
  const store: Store = {
    workspaces,
    users: [{ id: 'u_owner', notificationPrefs: {} }],
    chartAccounts: [{ id: 'acc_eur', workspaceId: 'ws_on', currency: 'EUR' }],
    bankLines: [
      { id: 'bl_usd', workspaceId: 'ws_on', date: '2026-12-21', description: 'USD line', amountCents: 7000, currency: 'USD', status: 'pending' },
      { id: 'bl_cross', workspaceId: 'ws_on', date: '2026-12-21', description: 'USD against JPY', amountCents: 12000, currency: 'USD', status: 'pending' },
      { id: 'bl_unknown', workspaceId: 'ws_on', date: '2026-12-21', description: 'Unknown currency', amountCents: 12000, status: 'pending' },
      { id: 'bl_account', workspaceId: 'ws_on', date: '2026-12-21', description: 'Account currency', amountCents: -5000, accountId: 'acc_eur', status: 'pending' },
    ],
    invoices: [
      { id: 'inv_usd', workspaceId: 'ws_on', status: 'sent', amountCents: 7000, amountPaidCents: 0, currency: 'USD' },
      { id: 'inv_jpy', workspaceId: 'ws_on', status: 'sent', amountCents: 12000, amountPaidCents: 0, currency: 'JPY' },
    ],
    bills: [
      { id: 'bill_eur', workspaceId: 'ws_on', status: 'approved', amountCents: 7000, amountPaidCents: 1000, depositCents: 1000, currency: 'EUR' },
      { id: 'bill_unknown', workspaceId: 'ws_on', status: 'approved', amountCents: 5000, amountPaidCents: 0 },
    ],
  };
  const f = fakeDb(store);
  const result = await runDailyBankMatchingWorkflow(f.db, { today: '2026-12-22' });
  assert.deepEqual(result, { workspaces: 1, proposals: 2, skipped: 2, notified: 1, errors: 0, truncated: 0 });
  assert.deepEqual(f.writes.map(row => row.collection), ['notifications']);
});

test('Section F F07: open rows are filtered before the cap, and a reached cap is reported in the notice', async () => {
  const paid = Array.from({ length: 2005 }, (_, i) => ({
    id: `a${String(i).padStart(4, '0')}`, workspaceId: 'ws_on', vendorName: 'City Electric', dueDate: '2026-12-24', amountCents: 100, status: 'paid', currency: 'USD',
  }));
  const store: Store = {
    workspaces, users: [{ id: 'u_owner', notificationPrefs: {} }],
    bills: [...paid, { id: 'z_open', workspaceId: 'ws_on', vendorName: 'City Electric', dueDate: '2026-12-24', amountCents: 100, status: 'open', currency: 'USD' }],
  };
  const f = fakeDb(store);
  const result = await runDailyUtilityBillsWorkflow(f.db, { today: '2026-12-22' });
  assert.deepEqual(result, { workspaces: 1, proposals: 1, skipped: 0, notified: 1, errors: 0, truncated: 0 });
  const receiptsStore: Store = {
    workspaces, users: [{ id: 'u_owner', notificationPrefs: {} }],
    documents: Array.from({ length: 2001 }, (_, i) => ({ id: `d${String(i).padStart(4, '0')}`, workspaceId: 'ws_on', name: `${'long receipt name '.repeat(i === 0 ? 15 : 0)}r${i}.pdf`, fileUrl: `https://files.example/${i}` })),
  };
  const capped = fakeDb(receiptsStore);
  const receiptResult = await runDailyReceiptWorkflow(capped.db, { today: '2026-12-22' });
  assert.deepEqual(receiptResult, { workspaces: 1, proposals: 2000, skipped: 0, notified: 1, errors: 0, truncated: 1 });
  assert.match(String(capped.writes[0].row.message), /Only the first 2000 open items were checked; more may exist/);
});

test('Section F F07: one failing workspace does not stop the other workspaces and is counted', async () => {
  const store: Store = {
    workspaces: [
      ...workspaces,
      { id: 'ws_fail', uid: 'u_fail', currency: 'USD', scheduledWorkflows: { utilityBills: { enabled: true } } },
    ],
    users: [{ id: 'u_owner', notificationPrefs: {} }, { id: 'u_fail', notificationPrefs: {} }],
    bills: [
      { id: 'b_ok', workspaceId: 'ws_on', vendorName: 'City Electric', dueDate: '2026-12-24', amountCents: 12000, currency: 'USD', status: 'draft' },
      { id: 'b_bad', workspaceId: 'ws_fail', vendorName: 'City Electric', dueDate: '2026-12-24', amountCents: 12000, currency: 'USD', status: 'draft' },
    ],
  };
  const f = fakeDb(store, { fail: (table, workspaceId) => table === 'bills' && workspaceId === 'ws_fail' });
  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { logged.push(args.join(' ')); };
  let result: Awaited<ReturnType<typeof runDailyUtilityBillsWorkflow>>;
  try {
    result = await runDailyUtilityBillsWorkflow(f.db, { today: '2026-12-22' });
  } finally {
    console.error = original;
  }
  assert.deepEqual(result, { workspaces: 2, proposals: 1, skipped: 0, notified: 1, errors: 1, truncated: 0 });
  assert.equal(f.notificationRows.size, 1);
  assert.equal(logged.length, 1, 'the failed workspace is logged once');
  assert.match(logged[0], /ws_fail/);
  assert.match(logged[0], /read failed: bills/);
});
