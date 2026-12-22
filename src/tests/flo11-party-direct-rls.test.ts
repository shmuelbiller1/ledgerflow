import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { asPgBrowser } from './helpers/pgWriteBoundary';

test('direct customer/vendor/invoice/bill/transaction/schedule/account/item/project and other linked records lookup respects RLS even when the requested id is known', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, async () => {
  const client = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
  await client.connect();
  const tag = `flo11_direct_${randomBytes(5).toString('hex')}`;
  const ownerA = `${tag}_owner_a`, ownerB = `${tag}_owner_b`, viewerA = `${tag}_viewer_a`, viewerB = `${tag}_viewer_b`, a = `${tag}_a`, b = `${tag}_b`;
  try {
    for (const [id, owner, viewer] of [[a, ownerA, viewerA], [b, ownerB, viewerB]]) {
      await client.query('insert into public.workspaces (id,data) values ($1,$2)', [id, { uid: owner, name: id, members: [owner, viewer], roles: { [owner]: 'owner', [viewer]: 'viewer' } }]);
      for (const table of ['customers', 'vendors', 'invoices', 'bills', 'transactions', 'recurring', 'chartAccounts', 'inventory', 'projects', 'estimates', 'purchaseOrders', 'payments', 'creditNotes', 'vendorCredits', 'fixedAssets', 'loans', 'journalEntries', 'periods', 'documents', 'reconciliations', 'stockMoves', 'budgets', 'taxRates']) {
        await client.query(`insert into public."${table}" (id,data) values ($1,$2)`, [`${id}_${table}`, { workspaceId: id, uid: owner, name: id, ...(table === 'transactions' ? { status: 'completed', date: '2026-01-01', lines: [{ accountId: 'cash', amountCents: 100 }, { accountId: 'income', amountCents: -100 }] } : {}), ...(table === 'journalEntries' ? { status: 'draft', lines: [] } : {}) }]);
      }
    }
    for (const table of ['customers', 'vendors', 'invoices', 'bills', 'transactions', 'recurring', 'chartAccounts', 'inventory', 'projects', 'estimates', 'purchaseOrders', 'payments', 'creditNotes', 'vendorCredits', 'fixedAssets', 'loans', 'journalEntries', 'periods', 'documents', 'reconciliations', 'stockMoves', 'budgets', 'taxRates']) {
      for (const [uid, allowed, denied] of [[ownerA, a, b], [ownerB, b, a], [viewerA, a, b], [viewerB, b, a]]) {
        // #1029: a view-only member reads vendors without bank account numbers
        const source = table === 'vendors' && (uid === viewerA || uid === viewerB) ? 'vendorDirectory' : table;
        const [visible, hidden] = await asPgBrowser(client, uid, async () => [
          await client.query(`select id,data from public."${source}" where id = $1`, [`${allowed}_${table}`]),
          await client.query(`select id,data from public."${source}" where id = $1`, [`${denied}_${table}`]),
        ]);
        assert.equal(visible.rowCount, 1);
        assert.equal(visible.rows[0].data.workspaceId, allowed);
        assert.equal(hidden.rowCount, 0);
      }
    }
  } finally {
    for (const table of ['customers', 'vendors', 'invoices', 'bills', 'transactions', 'recurring', 'chartAccounts', 'inventory', 'projects', 'estimates', 'purchaseOrders', 'payments', 'creditNotes', 'vendorCredits', 'fixedAssets', 'loans', 'journalEntries', 'periods', 'documents', 'reconciliations', 'stockMoves', 'budgets', 'taxRates']) await client.query(`delete from public."${table}" where workspace_id = any($1)`, [[a, b]]);
    await client.query('delete from public.workspaces where id = any($1)', [[a, b]]);
    await client.end();
  }
});
