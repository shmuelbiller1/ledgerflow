/**
 * Odoo-inspired import/export recovery gap: export → purge → restore → verify.
 *
 * Odoo reference (concepts only): `test_account_move_import_template.py`
 * (import/export round-trip). LedgerFlow's restore requires the backup's
 * workspace id to match the target, so the "fresh workspace" flow is:
 * export, purge the workspace's records, restore into the same id, and prove
 * the books are identical — including the EG-2 payment-ledger rows, which a
 * plain trial-balance check would miss. The backup is restored exactly as
 * exported — a JSON round-trip with its checksum and lock signature intact —
 * so the test proves an ordinary exported file imports with integrity
 * verification on, not bypassed.
 *
 * Hand-worked figures: the workspace holds one invoice 120.00 (A/R 120.00 /
 * Revenue 100.00 / Tax 20.00), one payment 60.00 (Bank 60.00 / A/R 60.00),
 * one credit 30.00 applied (issuance: Revenue 30.00 / A/R 30.00). After the
 * round-trip: trial balance identical, Σ allocation rows = 90.00 =
 * amountPaidCents, invoice status partially_paid.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { Firestore } from '../server/db/pgFirestore';
import { exportWorkspaceBackup, restoreWorkspaceBackup } from '../server/services/workspaceRestoreService';

const url = process.env.LF_TEST_DATABASE_URL;

describe('Odoo gap: export, purge, restore — books identical (database)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_gaprestore_${crypto.randomBytes(4).toString('hex')}`;
  const id = (s: string) => `${ws}_${s}`;
  let db: Firestore;
  let svc: typeof import('../server/services/paymentService');
  let credits: typeof import('../server/services/creditService');
  let ledger: typeof import('../server/services/allocationLedger');

  const trialBalance = async () => {
    const snap = await db.collection('transactions').where('workspaceId', '==', ws).get();
    const tb: Record<string, number> = {};
    for (const d of snap.docs) {
      const tx = d.data();
      if (tx.status === 'draft' || tx.status === 'void') continue;
      for (const l of tx.lines as Array<{ accountId: string; amountCents: number }>) {
        tb[l.accountId] = (tb[l.accountId] || 0) + l.amountCents;
      }
    }
    return tb;
  };
  const ids = async (coll: string) => (await db.collection(coll).where('workspaceId', '==', ws).get()).docs.map(d => d.id).sort();
  const purge = async () => {
    // no silent catch: a failed purge must fail the test, not hide behind it
    for (const table of ['paymentAllocations', 'allocationOperations', 'idempotencyKeys', 'transactions', 'payments', 'invoices', 'creditNotes', 'chartAccounts', 'auditLogs', 'numberingSeries']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
    }
    // every relevant collection is provably empty before the restore
    for (const coll of ['transactions', 'invoices', 'payments', 'creditNotes', 'chartAccounts']) {
      assert.deepEqual(await ids(coll), [], `${coll} is empty after the purge`);
    }
    const { rows } = await db.pool.query(`select count(*)::int as n from public."paymentAllocations" where workspace_id = $1`, [ws]);
    assert.equal(rows[0].n, 0, 'paymentAllocations is empty after the purge');
  };

  before(async () => {
    process.env.DATABASE_URL = url;
    svc = await import('../server/services/paymentService');
    credits = await import('../server/services/creditService');
    ledger = await import('../server/services/allocationLedger');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ uid: 'owner-1', name: 'Books', currency: 'USD', members: ['owner-1'], timezone: 'UTC' });
    const account = (key: string, name: string, type: string, category = '') =>
      db.collection('chartAccounts').doc(id(key)).set({ workspaceId: ws, uid: 'owner-1', name, type, category });
    await account('bank', 'Bank', 'asset', 'Cash');
    await account('ar', 'Accounts Receivable', 'asset', 'Receivables');
    await account('rev', 'Sales Revenue', 'income', 'Revenue');
    await account('tax', 'Sales Tax Payable', 'liability', 'Taxes');
    await db.collection('transactions').doc(id('accrual')).set({
      workspaceId: ws, uid: 'owner-1', date: '2026-10-01', description: 'Invoice INV-R', status: 'completed',
      type: 'actual', currency: 'USD', exchangeRate: 1, totalAmountCents: 12000,
      metadata: { invoiceId: id('INV-R'), type: 'invoice-accrual' },
      lines: [
        { accountId: id('ar'), accountName: 'Accounts Receivable', amountCents: 12000 },
        { accountId: id('rev'), accountName: 'Sales Revenue', amountCents: -10000 },
        { accountId: id('tax'), accountName: 'Sales Tax Payable', amountCents: -2000 },
      ],
    });
    await db.collection('invoices').doc(id('INV-R')).set({
      workspaceId: ws, uid: 'owner-1', customerId: 'acme', customerName: 'Acme', number: 'INV-R',
      date: '2026-10-01', dueDate: '2026-10-31', status: 'sent', currency: 'USD',
      amountCents: 12000, amountPaidCents: 0, taxAmountCents: 2000, taxVersion: 2, arAccountId: id('ar'),
    });
    await svc.createPaymentAtomic(db, {
      workspaceId: ws, uid: 'owner-1', paymentDate: '2026-10-10', amountCents: 6000,
      cashAccountId: id('bank'), customerId: 'acme', entityName: 'Acme',
      allocations: [{ documentId: id('INV-R'), documentType: 'invoice', amountCents: 6000 }],
    });
    await db.collection('creditNotes').doc(id('CN-R')).set({
      workspaceId: ws, uid: 'owner-1', customerId: 'acme', number: 'CN-R', date: '2026-10-05',
      status: 'open', currency: 'USD', amountCents: 3000, remainingCents: 3000,
    });
    await db.collection('transactions').doc(id('CN-R-posting')).set({
      workspaceId: ws, uid: 'owner-1', date: '2026-10-05', description: 'Credit CN-R', status: 'completed',
      type: 'actual', currency: 'USD', exchangeRate: 1, totalAmountCents: 3000,
      metadata: { creditNoteId: id('CN-R'), type: 'credit-note-issuance' },
      lines: [
        { accountId: id('rev'), accountName: 'Sales Revenue', amountCents: 3000 },
        { accountId: id('ar'), accountName: 'Accounts Receivable', amountCents: -3000 },
      ],
    });
    await credits.applyCredit(db, { workspaceId: ws, kind: 'customer', uid: 'owner-1', creditId: id('CN-R'), documentId: id('INV-R'), amountCents: 3000, date: '2026-10-12' });
  });

  after(async () => {
    await purge();
    await db.pool.query(`delete from public."workspaces" where id = $1`, [ws]).catch(() => undefined);
    await db.terminate();
  });

  test('export, purge, restore: trial balance, documents and allocation rows are identical', async () => {
    const before = {
      tb: await trialBalance(),
      invoices: await ids('invoices'),
      payments: await ids('payments'),
      transactions: await ids('transactions'),
      rows: (await ledger.allocationsOf(db, null, ws, id('INV-R'))).map(r => [r.allocationId, r.kind, r.amountCents, r.baseClearedCents, r.baseSettledCents]),
    };
    const invBefore = (await db.collection('invoices').doc(id('INV-R')).get()).data()!;
    assert.equal(invBefore.amountPaidCents, 9000, '60.00 paid + 30.00 credited');
    assert.equal(before.rows.reduce((s, r) => s + Number(r[2]), 0), 9000, 'rows agree with the document');

    const backup = await exportWorkspaceBackup(db, ws, 'owner-1');
    assert.ok((backup.paymentAllocations as unknown[]).length >= 2, 'the backup carries the payment-ledger rows');
    // the exporter signs the backup: the checksum must be present and the restore must verify it —
    // stripping it here would prove nothing about an ordinary exported file
    assert.match(String(backup.metadata.checksum), /^[0-9a-f]{64}$/, 'the exporter includes a SHA-256 checksum');
    assert.match(String(backup.metadata.lockSignature), /^[0-9a-f]{64}$/, 'the exporter includes the lock-period signature');
    const roundTripped = JSON.parse(JSON.stringify(backup)) as typeof backup;
    assert.equal(roundTripped.metadata.checksum, backup.metadata.checksum, 'the checksum survives JSON serialization');

    await purge();
    assert.deepEqual(await ids('transactions'), [], 'the purge emptied the books');

    const result = await restoreWorkspaceBackup(db, ws, roundTripped);
    assert.equal(result.counts.transactions, before.transactions.length, 'every entry restored');
    assert.deepEqual(await trialBalance(), before.tb, 'the trial balance is identical');
    assert.deepEqual(await ids('invoices'), before.invoices);
    assert.deepEqual(await ids('payments'), before.payments);
    assert.deepEqual(await ids('transactions'), before.transactions, 'entry identities preserved');
    const rowsAfter = (await ledger.allocationsOf(db, null, ws, id('INV-R'))).map(r => [r.allocationId, r.kind, r.amountCents, r.baseClearedCents, r.baseSettledCents]);
    assert.deepEqual(rowsAfter, before.rows, 'allocation rows identical, including base figures');
    const invAfter = (await db.collection('invoices').doc(id('INV-R')).get()).data()!;
    assert.equal(invAfter.amountPaidCents, 9000);
    assert.equal(invAfter.status, 'partially_paid');
  });

  test('restoring the same backup again does not duplicate records', async () => {
    const backup = await exportWorkspaceBackup(db, ws, 'owner-1');
    assert.match(String(backup.metadata.checksum), /^[0-9a-f]{64}$/, 'the exporter includes a SHA-256 checksum');
    const roundTripped = JSON.parse(JSON.stringify(backup)) as typeof backup;
    const countsBefore = {
      transactions: (await ids('transactions')).length,
      invoices: (await ids('invoices')).length,
      payments: (await ids('payments')).length,
    };
    await restoreWorkspaceBackup(db, ws, roundTripped);
    assert.deepEqual({
      transactions: (await ids('transactions')).length,
      invoices: (await ids('invoices')).length,
      payments: (await ids('payments')).length,
    }, countsBefore, 'a second restore is a no-op on counts');
    const rows = await ledger.allocationsOf(db, null, ws, id('INV-R'));
    assert.equal(rows.reduce((s, r) => s + r.amountCents, 0), 9000, 'rows still agree with the document');
  });

  test('a tampered backup is refused and writes nothing', async () => {
    const backup = await exportWorkspaceBackup(db, ws, 'owner-1');
    const before = await ids('transactions');
    // a ledger-valid tamper (description only) can only be caught by the checksum —
    // this proves the integrity verification actually fires, not just the ledger door
    const descTampered = JSON.parse(JSON.stringify(backup)) as Record<string, unknown> & { transactions: Array<Record<string, unknown>> };
    descTampered.transactions[0].description = 'tampered description';
    await assert.rejects(restoreWorkspaceBackup(db, ws, descTampered), (err: unknown) => /checksum mismatch/i.test(err instanceof Error ? err.message : String(err)));
    assert.deepEqual(await ids('transactions'), before, 'nothing was written');
    // a ledger-invalid tamper is refused by the ledger door (before the checksum is even checked)
    const tampered = JSON.parse(JSON.stringify(backup)) as Record<string, unknown> & { transactions: Array<Record<string, unknown>> };
    tampered.transactions[0].totalAmountCents = 999999;
    await assert.rejects(restoreWorkspaceBackup(db, ws, tampered), (err: unknown) => /checksum|not a valid ledger entry/i.test(err instanceof Error ? err.message : String(err)));
    assert.deepEqual(await ids('transactions'), before, 'nothing was written');
  });
});
