/**
 * Bank statement lines against a real database: importing them with their ledger entries
 * (POST /api/v1/transactions/bulk), paying invoices from a deposit and splitting a line
 * (POST /api/v1/transactions/bank-lines/:id/pay|split, src/server/services/bankLineService.ts).
 * Runs when LF_TEST_DATABASE_URL is set.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Firestore } from '../server/db/pgFirestore';

const url = process.env.LF_TEST_DATABASE_URL;

describe('Banking', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const suffix = crypto.randomBytes(4).toString('hex');
  const ws = `ws_bank_${suffix}`;
  const id = (name: string) => `${ws}_${name}`;
  let server: Server;
  let base = '';
  let db: Firestore;

  const post = async (uid: string, path: string, body: Record<string, unknown>) => {
    const res = await fetch(`${base}/api/v1/transactions${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-test-uid': uid },
      body: JSON.stringify({ workspaceId: ws, ...body }),
    });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };
  const data = async (coll: string, docId: string) => (await db.collection(coll).doc(docId).get()).data() || {};
  const lines = (tx: Record<string, unknown>) => (tx.lines as { accountId: string; amountCents: number }[]).map(l => [l.accountId, l.amountCents]);
  const pendingLine = (name: string, amountCents: number) => db.collection('bankLines').doc(id(name)).set({
    workspaceId: ws, uid: 'owner-1', date: '2026-06-10', description: `Line ${name}`, amountCents, status: 'pending', matchedTransactionId: null,
  });

  before(async () => {
    process.env.DATABASE_URL = url;
    const express = (await import('express')).default;
    const { transactionRouter } = await import('../server/routes/transactionRoutes');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ uid: 'owner-1', name: 'Bank', currency: 'USD', members: ['owner-1', 'view-1'], roles: { 'view-1': 'viewer' } });
    const account = (name: string, fields: Record<string, unknown>) => db.collection('chartAccounts').doc(id(name)).set({ workspaceId: ws, ...fields });
    await account('bank', { name: 'Checking', type: 'asset', category: 'Cash', code: '1000' });
    await account('ar', { name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' });
    await account('sales', { name: 'Sales', type: 'revenue', category: 'Revenue', code: '4000' });
    await account('supplies', { name: 'Supplies', type: 'expense', category: 'Supplies', code: '6100' });
    await account('fuel', { name: 'Fuel', type: 'expense', category: 'Travel', code: '6200' });
    for (const [name, customerId, cents] of [['inv1', 'c1', 10000], ['inv2', 'c1', 8000], ['inv3', 'c2', 5000]] as const) {
      await db.collection('invoices').doc(id(name)).set({ workspaceId: ws, customerId, customerName: customerId, amountCents: cents, amountPaidCents: 0, status: 'sent', dueDate: '2026-07-01', currency: 'USD' });
    }

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: String(req.header('x-test-uid')) }; next(); });
    app.use('/api/v1/transactions', transactionRouter);
    app.use('/api/v1/documents', (await import('../server/routes/documentPostRoutes')).documentPostRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    for (const table of ['transactions', 'bankLines', 'payments', 'invoices', 'chartAccounts', 'auditLogs', 'idempotencyKeys', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
    }
    await db.terminate();
  });

  test('import: bank lines and their entries are saved together by the server', async () => {
    const tx = {
      id: id('imp-tx'), date: '2026-06-01', description: 'Coffee', totalAmountCents: 450, currency: 'USD', status: 'completed', type: 'bank_import',
      lines: [{ accountId: id('supplies'), amountCents: 450 }, { accountId: id('bank'), amountCents: -450 }],
    };
    const bankLines = [
      { id: id('imp-1'), date: '2026-06-01', description: 'Coffee', amountCents: -450, status: 'matched', matchedTransactionId: id('imp-tx') },
      { id: id('imp-2'), date: '2026-06-02', description: 'Unknown', amountCents: -1200, status: 'pending', importFile: 'june.csv', importRow: 7 },
    ];
    assert.equal((await post('view-1', '/bulk', { transactions: [tx], bankLines })).status, 403);
    const res = await post('owner-1', '/bulk', { transactions: [tx], bankLines });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal((await data('bankLines', id('imp-1'))).matchedTransactionId, id('imp-tx'));
    assert.equal((await data('bankLines', id('imp-2'))).status, 'pending');
    assert.equal((await data('bankLines', id('imp-2'))).workspaceId, ws);
    // B-5: the server records the source and one batch id for the request; file and row are kept as sent
    const [one, two] = [await data('bankLines', id('imp-1')), await data('bankLines', id('imp-2'))];
    assert.deepEqual([one.source, two.source], ['statement_import', 'statement_import']);
    assert.match(String(one.importBatchId), /^imp_[0-9a-f]{18}$/);
    assert.equal(two.importBatchId, one.importBatchId, 'one import request, one batch id');
    assert.deepEqual([two.importFile, two.importRow, one.importFile], ['june.csv', 7, undefined]);
    assert.equal((await post('owner-1', '/bulk', { transactions: [], bankLines: [{ ...bankLines[1], id: id('imp-4'), importIdentity: 'x:y:z', source: 'plaid' }] })).status, 400, 'the browser cannot claim a source');
    // Same line again, or a line pointing at an entry outside the request: refused
    assert.equal((await post('owner-1', '/bulk', { transactions: [], bankLines: [bankLines[1]] })).status, 409);
    assert.equal((await post('owner-1', '/bulk', { transactions: [], bankLines: [{ ...bankLines[0], id: id('imp-3') }] })).status, 400);
  });

  test('a deposit pays two invoices of one customer: payment record, ledger entry, line matched', async () => {
    await pendingLine('dep', 18000);
    const res = await post('owner-1', `/bank-lines/${id('dep')}/pay`, {
      bankAccountId: id('bank'), allocations: [{ documentId: id('inv1'), amountCents: 10000 }, { documentId: id('inv2'), amountCents: 8000 }],
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const payment = await data('payments', String(res.body.paymentId));
    assert.equal(payment.direction, 'received');
    assert.equal(payment.status, 'posted');
    assert.equal(payment.contactId, 'c1');
    assert.equal(payment.unappliedCents, 0);
    assert.deepEqual(lines(await data('transactions', String(res.body.transactionId))), [[id('bank'), 18000], [id('ar'), -18000]]);
    assert.equal((await data('invoices', id('inv1'))).status, 'paid');
    assert.equal((await data('invoices', id('inv2'))).settledByRecordsCents, 8000);
    const line = await data('bankLines', id('dep'));
    assert.equal(line.status, 'matched');
    assert.equal(line.matchedTransactionId, res.body.transactionId);
    // A matched line can't be used again
    assert.equal((await post('owner-1', `/bank-lines/${id('dep')}/pay`, { bankAccountId: id('bank'), allocations: [{ documentId: id('inv3'), amountCents: 1 }] })).status, 409);
  });

  test('refused: invoices of two customers, more than the line, a non-bank account', async () => {
    await pendingLine('dep2', 5000);
    assert.equal((await post('owner-1', `/bank-lines/${id('dep2')}/pay`, { bankAccountId: id('bank'), allocations: [{ documentId: id('inv3'), amountCents: 5001 }] })).status, 400);
    assert.equal((await post('owner-1', `/bank-lines/${id('dep2')}/pay`, { bankAccountId: id('sales'), allocations: [{ documentId: id('inv3'), amountCents: 5000 }] })).status, 400);
    await db.collection('invoices').doc(id('inv4')).set({ workspaceId: ws, customerId: 'c3', amountCents: 100, status: 'sent', dueDate: '2026-07-01' });
    assert.equal((await post('owner-1', `/bank-lines/${id('dep2')}/pay`, { bankAccountId: id('bank'), allocations: [{ documentId: id('inv3'), amountCents: 4900 }, { documentId: id('inv4'), amountCents: 100 }] })).status, 400);
    assert.equal((await data('bankLines', id('dep2'))).status, 'pending');
  });

  test('a foreign invoice cannot be paid from a bank line: its amounts are not the bank’s money', async () => {
    await db.collection('invoices').doc(id('eur')).set({ workspaceId: ws, customerId: 'c-eur', customerName: 'c-eur', amountCents: 10_000, amountPaidCents: 0, status: 'sent', dueDate: '2026-07-01', date: '2026-06-01', currency: 'EUR', exchangeRate: 1.1 });
    await pendingLine('eurdep', 11_000);
    const res = await post('owner-1', `/bank-lines/${id('eurdep')}/pay`, { bankAccountId: id('bank'), allocations: [{ documentId: id('eur'), amountCents: 10_000 }] });
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal((await data('bankLines', id('eurdep'))).status, 'pending');
    assert.equal((await data('invoices', id('eur'))).amountPaidCents, 0);
  });

  test('split a card payment over two expense accounts', async () => {
    await pendingLine('card', -8000);
    assert.equal((await post('owner-1', `/bank-lines/${id('card')}/split`, { bankAccountId: id('bank'), splits: [{ accountId: id('supplies'), amountCents: 5000 }] })).status, 400);
    const res = await post('owner-1', `/bank-lines/${id('card')}/split`, {
      bankAccountId: id('bank'), splits: [{ accountId: id('supplies'), amountCents: 5000 }, { accountId: id('fuel'), amountCents: 3000, description: 'Fuel' }],
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(lines(await data('transactions', String(res.body.transactionId))), [[id('bank'), -8000], [id('supplies'), 5000], [id('fuel'), 3000]]);
    assert.equal((await data('bankLines', id('card'))).status, 'matched');
  });

  test('a viewer cannot clear bank lines', async () => {
    await pendingLine('v', 100);
    assert.equal((await post('view-1', `/bank-lines/${id('v')}/split`, { bankAccountId: id('bank'), splits: [{ accountId: id('sales'), amountCents: 100 }] })).status, 403);
  });

  test('#830: only a ledger writer changes a bank line, in an open period, matched to an entry of this workspace', async () => {
    const patch = async (uid: string, lineId: string, data: Record<string, unknown>) => {
      const res = await fetch(`${base}/api/v1/transactions/bank-lines/${lineId}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json', 'x-test-uid': uid }, body: JSON.stringify({ workspaceId: ws, ...data }),
      });
      return res.status;
    };
    await pendingLine('p830', -5000);
    await db.collection('transactions').doc(id('own-tx')).set({ workspaceId: ws, uid: 'owner-1', date: '2026-06-10', status: 'completed', totalAmountCents: 5000, lines: [{ accountId: id('bank'), amountCents: -5000 }, { accountId: id('supplies'), amountCents: 5000 }] });
    await db.collection('transactions').doc(`other_${suffix}`).set({ workspaceId: `other_${suffix}`, uid: 'x', date: '2026-06-10', status: 'draft', totalAmountCents: 0, lines: [] });
    assert.equal(await patch('view-1', id('p830'), { status: 'matched', matchedTransactionId: id('own-tx') }), 403);
    assert.equal(await patch('owner-1', id('p830'), { status: 'matched', matchedTransactionId: `other_${suffix}` }), 404);
    assert.equal((await data('bankLines', id('p830'))).status, 'pending');
    assert.equal(await patch('owner-1', id('p830'), { status: 'matched', matchedTransactionId: id('own-tx') }), 200);
    assert.equal((await data('bankLines', id('p830'))).matchedTransactionId, id('own-tx'));
    // a line in a closed period stays as it is
    await pendingLine('closed830', -100);
    await db.collection('workspaces').doc(ws).update({ lockDate: '2026-06-30' });
    try {
      assert.equal(await patch('owner-1', id('closed830'), { status: 'ignored' }), 409);
      assert.equal((await data('bankLines', id('closed830'))).status, 'pending');
    } finally {
      await db.collection('workspaces').doc(ws).update({ lockDate: null });
      await db.collection('transactions').doc(`other_${suffix}`).delete();
    }
  });

  test('#1762: a transfer between cash accounts in different currencies is refused and saves no entry', async () => {
    const refusal = 'The two cash accounts use different currencies, so the transfer was refused. No exchange rate is guessed, and nothing was saved.';
    await db.collection('chartAccounts').doc(id('eur_bank')).set({ workspaceId: ws, name: 'Euro Bank', type: 'asset', category: 'Cash', code: '1005', currency: 'EUR' });
    const crossCurrency = {
      id: id('fx-transfer'), workspaceId: ws, date: '2026-06-15', description: 'USD to EUR transfer', totalAmountCents: 10000,
      currency: 'USD', status: 'completed', type: 'journal',
      lines: [{ accountId: id('bank'), amountCents: -10000 }, { accountId: id('eur_bank'), amountCents: 10000 }],
    };
    const refused = await post('owner-1', '', { transaction: crossCurrency });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.equal(refused.body.message, refusal);
    assert.equal((await db.collection('transactions').doc(id('fx-transfer')).get()).exists, false, 'no entry is saved');
    const { serverAnswerIn } = await import('../server/services/serverAnswers');
    assert.equal(serverAnswerIn(refusal, 'es'), 'Las dos cuentas de efectivo usan monedas distintas, por lo que se rechazó la transferencia. No se calcula ningún tipo de cambio y no se guardó nada.');
    const { serverAnswer, serverAnswersReady } = await import('../locales/serverAnswer');
    const { setChosenLanguage } = await import('../locales/table');
    setChosenLanguage('he');
    try {
      await serverAnswersReady();
      assert.equal(serverAnswer(refusal), 'שני חשבונות המזומנים במטבעות שונים, ולכן ההעברה נדחתה. לא מניחים שער חליפין ולא נשמר דבר.');
    } finally {
      setChosenLanguage('en');
    }

    // A same-currency transfer still works, including a legacy account without its own currency field.
    await db.collection('chartAccounts').doc(id('usd_bank')).set({ workspaceId: ws, name: 'Second USD Bank', type: 'asset', category: 'Cash', code: '1006', currency: 'USD' });
    const sameCurrency = {
      id: id('usd-transfer'), workspaceId: ws, date: '2026-06-15', description: 'USD to USD transfer', totalAmountCents: 10000,
      currency: 'USD', status: 'completed', type: 'journal',
      lines: [{ accountId: id('bank'), amountCents: -10000 }, { accountId: id('usd_bank'), amountCents: 10000 }],
    };
    const saved = await post('owner-1', '', { transaction: sameCurrency });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal((await db.collection('transactions').doc(id('usd-transfer')).get()).exists, true);
  });

  test('#1762 review: opening balances with USD and EUR banks save in the books currency', async () => {
    const usdBank = id('usd_open_bank'), eurBank = id('eur_open_bank'), equity = id('opening_equity');
    const account = (docId: string, fields: Record<string, unknown>) => db.collection('chartAccounts').doc(docId).set({ workspaceId: ws, ...fields });
    await account(usdBank, { name: 'USD Opening Bank', type: 'asset', category: 'Cash', code: '1007', currency: 'USD' });
    await account(eurBank, { name: 'EUR Opening Bank', type: 'asset', category: 'Cash', code: '1008', currency: 'EUR' });
    await account(equity, { name: 'Opening Balance Equity', type: 'equity', category: 'Equity', code: '3900', currency: 'USD' });
    const { recordOpeningBalances } = await import('../server/services/openingBalanceService');
    const result = await recordOpeningBalances(db as never, {
      workspaceId: ws, uid: 'owner-1', date: '2026-01-01',
      balances: [{ accountId: usdBank, amountCents: 250000 }, { accountId: eurBank, amountCents: 100000 }],
    });
    assert.ok(result.transactionId, 'the opening entry is saved');
    const entry = await data('transactions', result.transactionId);
    assert.equal(entry.currency, 'USD');
    assert.equal((entry.metadata as { type?: string } | undefined)?.type, 'opening-balance');
    assert.deepEqual(Object.fromEntries(((entry.lines || []) as Array<{ accountId: string; amountCents: number }>).map(l => [l.accountId, l.amountCents])), {
      [usdBank]: 250000, [eurBank]: 100000, [equity]: -350000,
    });
  });

  test('#1762 review: reversing an old cross-currency entry still saves the reversal', async () => {
    const oldEurBank = id('old_eur_bank'), oldId = id('old_cross_currency');
    await db.collection('chartAccounts').doc(oldEurBank).set({ workspaceId: ws, name: 'Old EUR Bank', type: 'asset', category: 'Cash', code: '1009', currency: 'EUR' });
    await db.collection('transactions').doc(oldId).set({
      id: oldId, workspaceId: ws, uid: 'owner-1', date: '2026-06-14', description: 'Old USD to EUR transfer', totalAmountCents: 10000,
      currency: 'USD', status: 'completed', type: 'actual',
      lines: [{ accountId: id('bank'), amountCents: -10000 }, { accountId: oldEurBank, amountCents: 10000 }],
    });
    const res = await post('owner-1', `/${oldId}/reverse`, { reversalDate: '2026-06-16', reason: 'Saved before the currency refusal' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const reversal = res.body.reversal as { id?: string; lines?: Array<{ accountId: string; amountCents: number }> } | undefined;
    assert.ok(reversal?.id, 'the reversal is saved');
    assert.equal((await data('transactions', oldId)).reversalEventId, reversal.id);
    assert.deepEqual(Object.fromEntries((reversal.lines || []).map(l => [l.accountId, l.amountCents])), {
      [id('bank')]: 10000, [oldEurBank]: -10000,
    });
  });

  test('#1762 review: a new USD to EUR transfer is still refused', async () => {
    const refusal = 'The two cash accounts use different currencies, so the transfer was refused. No exchange rate is guessed, and nothing was saved.';
    const eurBank = id('new_eur_bank'), txId = id('new_cross_currency');
    await db.collection('chartAccounts').doc(eurBank).set({ workspaceId: ws, name: 'New EUR Bank', type: 'asset', category: 'Cash', code: '1011', currency: 'EUR' });
    const refused = await post('owner-1', '', { transaction: {
      id: txId, workspaceId: ws, date: '2026-06-17', description: 'New USD to EUR transfer', totalAmountCents: 5000,
      currency: 'USD', status: 'completed', type: 'journal',
      lines: [{ accountId: id('bank'), amountCents: -5000 }, { accountId: eurBank, amountCents: 5000 }],
    } });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.equal(refused.body.message, refusal);
    assert.equal((await db.collection('transactions').doc(txId).get()).exists, false);
  });

  test('#1762 review: sender metadata cannot exempt a new cross-currency transfer', async () => {
    const refusal = 'The two cash accounts use different currencies, so the transfer was refused. No exchange rate is guessed, and nothing was saved.';
    const eurBank = id('bypass_eur_bank');
    await db.collection('chartAccounts').doc(eurBank).set({ workspaceId: ws, name: 'Bypass EUR Bank', type: 'asset', category: 'Cash', code: '1012', currency: 'EUR' });
    const base = {
      workspaceId: ws, date: '2026-06-18', description: 'Forged exemption transfer', totalAmountCents: 7000,
      currency: 'USD', status: 'completed', type: 'journal',
      lines: [{ accountId: id('bank'), amountCents: -7000 }, { accountId: eurBank, amountCents: 7000 }],
    };
    const forged: Array<[string, Record<string, unknown>]> = [
      ['opening-balance metadata', { ...base, metadata: { type: 'opening-balance' } }],
      ['reversal metadata flag', { ...base, metadata: { isReversal: true } }],
      ['reversesTxId metadata', { ...base, metadata: { reversesTxId: 'forged-original' } }],
      ['reversedTransactionId metadata', { ...base, metadata: { reversedTransactionId: 'forged-original' } }],
      ['reversal type', { ...base, type: 'reversal' }],
      ['void status', { ...base, status: 'void' }],
      ['sender currency and flags', { ...base, currency: 'EUR', type: 'reversal', status: 'void', metadata: { type: 'opening-balance', isReversal: true, reversesTxId: 'forged-original' } }],
    ];
    for (const [index, [label, transaction]] of forged.entries()) {
      const txId = id(`forged_exemption_${index}`);
      const response = await post('owner-1', '', { transaction: { ...transaction, id: txId } });
      assert.equal(response.status, 400, `${label}: ${JSON.stringify(response.body)}`);
      assert.equal(response.body.message, refusal, `${label}: ${JSON.stringify(response.body)}`);
      assert.equal((await db.collection('transactions').doc(txId).get()).exists, false, `${label}: no entry is saved`);
    }
  });

  test('#1762 review: a replacement cannot add a cross-currency transfer through a forged opening balance; netted lines are not one', async () => {
    const eurBank = id('replace_eur_bank'), equity = id('replace_equity'), forgedId = id('forged_opening');
    await db.collection('chartAccounts').doc(eurBank).set({ workspaceId: ws, name: 'Replace EUR Bank', type: 'asset', category: 'Cash', code: '1013', currency: 'EUR' });
    await db.collection('chartAccounts').doc(equity).set({ workspaceId: ws, name: 'Replace Equity', type: 'equity', category: 'Equity', code: '3901', currency: 'USD' });
    await db.collection('transactions').doc(forgedId).set({
      id: forgedId, workspaceId: ws, uid: 'owner-1', date: '2026-06-19', description: 'Says opening balance', totalAmountCents: 3000,
      currency: 'USD', status: 'completed', type: 'actual', metadata: { type: 'opening-balance' },
      lines: [{ accountId: id('bank'), amountCents: 3000 }, { accountId: equity, amountCents: -3000 }],
    });
    const refused = await post('owner-1', `/${forgedId}/reverse`, { reversalDate: '2026-06-20', reason: 'Replace', replacement: {
      date: '2026-06-20', description: 'Hidden transfer', totalAmountCents: 3000, currency: 'USD', status: 'completed', type: 'actual',
      lines: [{ accountId: id('bank'), amountCents: -3000 }, { accountId: eurBank, amountCents: 3000 }],
    } });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.match(JSON.stringify(refused.body), /different currencies/);
    const netted = await post('owner-1', '', { transaction: {
      id: id('netted_lines'), workspaceId: ws, date: '2026-06-20', description: 'Money leaves one bank; the EUR bank lines cancel', totalAmountCents: 9000,
      currency: 'USD', status: 'completed', type: 'journal',
      lines: [{ accountId: id('bank'), amountCents: -4000 }, { accountId: equity, amountCents: 4000 }, { accountId: eurBank, amountCents: 5000 }, { accountId: eurBank, amountCents: -5000 }],
    } });
    assert.ok(netted.status < 300, JSON.stringify(netted.body));
  });

  test('#1762 review: the same amounts at another rate are a change; unchanged saved money may be edited; a batch cannot make the transfer', async () => {
    const { crossCurrencyTransferRefusal } = await import('../kernel/validation/TransactionValidator');
    const accounts = new Map([
      ['usd', { type: 'asset', category: 'Cash', name: 'USD Bank', currency: 'USD' }],
      ['eur', { type: 'asset', category: 'Cash', name: 'EUR Bank', currency: 'EUR' }],
    ]);
    const saved = { currency: 'EUR', exchangeRate: 1.1, status: 'completed', lines: [{ accountId: 'usd', amountCents: -10000 }, { accountId: 'eur', amountCents: 10000 }] };
    const ask = (next: Record<string, unknown>) => crossCurrencyTransferRefusal(next as never, accounts, 'USD', saved as never);
    assert.equal(ask({ ...saved, status: 'reconciled' }), null, 'matching a bank line changes no money');
    assert.match(String(ask({ ...saved, exchangeRate: 2.2 })), /different currencies/, 'a new rate moves the books');

    const { batchWrites } = await import('../server/services/ledgerBatchUpdate');
    const eurBank = id('batch_eur_bank'), other = id('batch_usd_bank'), txId = id('batch_transfer');
    await db.collection('chartAccounts').doc(eurBank).set({ workspaceId: ws, name: 'Batch EUR Bank', type: 'asset', category: 'Cash', code: '1014', currency: 'EUR' });
    await db.collection('chartAccounts').doc(other).set({ workspaceId: ws, name: 'Batch USD Bank', type: 'asset', category: 'Cash', code: '1015', currency: 'USD' });
    const lines = [{ accountId: id('bank'), amountCents: -2000 }, { accountId: other, amountCents: 2000 }];
    await db.collection('transactions').doc(txId).set({ id: txId, workspaceId: ws, uid: 'owner-1', date: '2026-06-21', description: 'Same currency', totalAmountCents: 2000, currency: 'USD', status: 'draft', type: 'actual', lines });
    await assert.rejects(batchWrites(db as never, { workspaceId: ws, uid: 'owner-1', admin: false }, [{ id: txId, data: { lines: [lines[0], { accountId: eurBank, amountCents: 2000 }] } }] as never), /different currencies/);
    assert.deepEqual(((await data('transactions', txId)).lines as Array<{ accountId: string }>).map(l => l.accountId), [id('bank'), other]);
  });
});
