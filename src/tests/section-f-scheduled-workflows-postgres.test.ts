/**
 * Section F F07 on PostgreSQL: bank matching reads real invoice, bill, bank line and chart account
 * rows saved the way the app saves them (amountCents, amountPaidCents, depositCents, currency).
 * Requires LF_TEST_DATABASE_URL (CI provides it).
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Firestore } from '../server/db/firestore';
import { quoteIdent } from '../server/db/pg/sql';
import { runDailyBankMatchingWorkflow, runDailyMonthEndWorkflow, runDailyReceiptWorkflow } from '../server/services/scheduledWorkflows';

const url = process.env.LF_TEST_DATABASE_URL;
const tables = ['bankLines', 'invoices', 'bills', 'chartAccounts', 'documents', 'notifications', 'transactions', 'outboxEvents', 'auditLogs'];

describe('Section F scheduled bank matching on PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  test('bank matching finds real open balances, uses the account currency, and logs no workspace error', { timeout: 60_000 }, async t => {
    const workspaceId = `secf-workflows-${randomUUID()}`;
    const owner = `${workspaceId}-owner`;
    t.after(async () => {
      for (const table of tables) await live.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = $1`, [workspaceId]);
      await live.doc(`workspaces/${workspaceId}`).delete();
    });
    await live.doc(`workspaces/${workspaceId}`).create({
      uid: owner, name: 'Scheduled workflow test', members: [owner], roles: { [owner]: 'owner' }, currency: 'USD', timezone: 'UTC',
      scheduledWorkflows: { bankMatching: { enabled: true } },
    });
    await live.doc(`chartAccounts/${workspaceId}-cash`).create({ id: `${workspaceId}-cash`, workspaceId, name: 'Operating bank', type: 'asset', category: 'Cash', currency: 'USD' });
    await live.doc(`chartAccounts/${workspaceId}-eur`).create({ id: `${workspaceId}-eur`, workspaceId, name: 'Euro bank', type: 'asset', category: 'Cash', currency: 'EUR' });
    await live.doc(`invoices/${workspaceId}-open`).create({
      id: `${workspaceId}-open`, workspaceId, status: 'sent', currency: 'USD',
      amountCents: 150000, amountPaidCents: 30000,
    });
    await live.doc(`invoices/${workspaceId}-paid`).create({
      id: `${workspaceId}-paid`, workspaceId, status: 'sent', currency: 'USD',
      amountCents: 33300, amountPaidCents: 33300,
    });
    await live.doc(`bills/${workspaceId}-open`).create({
      id: `${workspaceId}-open`, workspaceId, status: 'approved', currency: 'EUR',
      amountCents: 70000, amountPaidCents: 10000, depositCents: 10000,
    });
    await live.doc(`bankLines/${workspaceId}-usd`).create({
      id: `${workspaceId}-usd`, workspaceId, date: '2026-12-21', description: 'Customer payment', status: 'pending',
      amountCents: 120000, currency: 'USD', accountId: `${workspaceId}-cash`,
    });
    await live.doc(`bankLines/${workspaceId}-eur`).create({
      id: `${workspaceId}-eur`, workspaceId, date: '2026-12-21', description: 'Supplier payment', status: 'pending',
      amountCents: -50000, accountId: `${workspaceId}-eur`,
    });
    await live.doc(`bankLines/${workspaceId}-unknown`).create({
      id: `${workspaceId}-unknown`, workspaceId, date: '2026-12-21', description: 'No currency', status: 'pending', amountCents: 999,
    });
    await live.doc(`bankLines/${workspaceId}-matched`).create({
      id: `${workspaceId}-matched`, workspaceId, date: '2026-12-21', description: 'Already matched', status: 'matched',
      amountCents: 120000, currency: 'USD', matchedTransactionId: 'tx-1', accountId: `${workspaceId}-cash`,
    });
    await live.doc(`bankLines/${workspaceId}-paid`).create({
      id: `${workspaceId}-paid`, workspaceId, date: '2026-12-21', description: 'Fully paid invoice', status: 'pending',
      amountCents: 33300, currency: 'USD', accountId: `${workspaceId}-cash`,
    });

    const errors: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
    let result: Awaited<ReturnType<typeof runDailyBankMatchingWorkflow>>;
    try {
      result = await runDailyBankMatchingWorkflow(live, { today: '2026-12-22' });
    } finally {
      console.error = original;
    }
    assert.deepEqual(errors, [], 'no workspace fails, including the bank line without a currency');
    assert.deepEqual(result, { workspaces: 1, proposals: 2, skipped: 2, notified: 1, errors: 0, truncated: 0 });

    const notices = await live.pool.query<{ data: { title: string; message: string; linkTab: string } }>(
      `select data from public.notifications where workspace_id = $1`, [workspaceId]);
    assert.equal(notices.rowCount, 1);
    assert.equal(notices.rows[0].data.title, 'Bank lines to match: 2 to review');
    assert.match(notices.rows[0].data.message, /Customer payment/);
    assert.match(notices.rows[0].data.message, /Supplier payment/);
    assert.equal(notices.rows[0].data.linkTab, 'sandbox-review');
    const posted = await live.pool.query(`select count(*)::int as count from public.transactions where workspace_id = $1`, [workspaceId]);
    assert.equal(posted.rows[0].count, 0, 'bank matching never posts a transaction');
  });

  test('H08: receipts and month-end run on real rows and write only in-app notices (no external delivery or high-risk action)', { timeout: 60_000 }, async t => {
    const workspaceId = `secf-workflows-h08-${randomUUID()}`;
    const owner = `${workspaceId}-owner`;
    t.after(async () => {
      for (const table of tables) await live.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = $1`, [workspaceId]);
      await live.doc(`workspaces/${workspaceId}`).delete();
    });
    await live.doc(`workspaces/${workspaceId}`).create({
      uid: owner, name: 'H08 receipts and month end', members: [owner], roles: { [owner]: 'owner' }, currency: 'USD', timezone: 'UTC',
      scheduledWorkflows: { receiptProcessing: { enabled: true }, monthEndChecklist: { enabled: true } },
      closeSteps: [
        { id: 'step-bank', title: 'Reconcile bank accounts', frequency: 'monthly' },
        { id: 'step-vat', title: 'Review VAT return', frequency: 'quarterly' },
      ],
    });
    await live.doc(`documents/${workspaceId}-receipt`).create({
      id: `${workspaceId}-receipt`, workspaceId, name: 'receipt-h08.pdf', fileUrl: 'https://files.example/h08-receipt',
    });
    await live.doc(`documents/${workspaceId}-linked`).create({
      id: `${workspaceId}-linked`, workspaceId, name: 'linked.pdf', fileUrl: 'https://files.example/linked', linkedCollection: 'bills', linkedId: 'bill-1',
    });

    const errors: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
    let receiptResult: Awaited<ReturnType<typeof runDailyReceiptWorkflow>>;
    let monthEndResult: Awaited<ReturnType<typeof runDailyMonthEndWorkflow>>;
    try {
      receiptResult = await runDailyReceiptWorkflow(live, { today: '2027-01-05' });
      monthEndResult = await runDailyMonthEndWorkflow(live, { today: '2027-01-05' });
    } finally {
      console.error = original;
    }
    assert.deepEqual(errors, []);
    assert.equal(receiptResult.errors, 0);
    assert.equal(monthEndResult.errors, 0);

    const notices = await live.pool.query<{ data: { kind: string; title: string; message: string; linkTab: string } }>(
      `select data from public.notifications where workspace_id = $1 order by data->>'eventKey'`, [workspaceId]);
    assert.equal(notices.rowCount, 2, 'one receipt notice and one month-end notice');
    const receiptNotice = notices.rows.find(row => row.data.kind === 'workflow.ready' && /Receipts to process/.test(row.data.title));
    const monthEndNotice = notices.rows.find(row => row.data.kind === 'workflow.ready' && /Month-end checklist/.test(row.data.title));
    assert.ok(receiptNotice, 'receipt workflow delivered its in-app notice');
    assert.match(receiptNotice.data.message, /receipt-h08\.pdf/);
    assert.doesNotMatch(receiptNotice.data.message, /linked\.pdf/, 'already linked receipts are not proposed');
    assert.match(receiptNotice.data.message, /Nothing was posted, paid, filed or emailed/);
    assert.ok(monthEndNotice, 'month-end workflow delivered its in-app notice');
    assert.match(monthEndNotice.data.message, /Close 2026-12/);
    assert.match(monthEndNotice.data.message, /Reconcile bank accounts/);
    assert.match(monthEndNotice.data.message, /Nothing was posted, paid, filed or emailed/);
    for (const notice of notices.rows) {
      assert.equal(notice.data.linkTab, 'sandbox-review');
    }

    // H08 safety: the workflows wrote only notifications. They did not post transactions, send
    // external email, or queue an outbox delivery, and no high-risk step was applied.
    for (const table of ['transactions', 'outboxEvents', 'auditLogs']) {
      const row = await live.pool.query<{ count: number }>(`select count(*)::int as count from public.${quoteIdent(table)} where workspace_id = $1`, [workspaceId]);
      assert.equal(row.rows[0].count, 0, `workflow left no ${table} row`);
    }
    const nonNotice = await live.pool.query<{ count: number }>(
      `select count(*)::int as count from public.notifications where workspace_id = $1 and coalesce(data->>'kind','') <> 'workflow.ready'`, [workspaceId]);
    assert.equal(nonNotice.rows[0].count, 0);
  });
});
