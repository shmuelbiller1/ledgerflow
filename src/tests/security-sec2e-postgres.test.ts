/** SEC-2e follow-up: real HTTP, ES256 and PostgreSQL, not an executor mock. */
import assert from 'node:assert/strict';
import { before, it } from 'node:test';
import { describePostgresEs256, type Es256LiveContext } from './helpers/es256LiveHarness';
import { TEST_CURRENCY } from './helpers/testCurrency';
import { commandRegistry } from '../server/commands/defaultRegistry';

const tables = ['customers', 'vendors', 'invoices', 'bills', 'payments', 'bankLines', 'transactions', 'documents', 'clientQueries'];

describePostgresEs256('SEC-2e: persisted wrong-object and parent-child HTTP refusals', 'sec2epg', [], tables, getCtx => {
  const id = (key: string) => `${getCtx().wsA}_${key}`;
  const command = (ctx: Es256LiveContext, name: string, input: Record<string, unknown>, token = ctx.tokens.ownerA, workspaceId = ctx.wsA) =>
    ctx.call('POST', `/api/v1/commands/${name}`, token, { workspaceId, input });

  before(async () => {
    const { db, wsA, wsB, uids } = getCtx();
    for (const [suffix, workspaceId, uid] of [['a', wsA, uids.ownerA], ['b', wsB, uids.ownerB]] as const) {
      await db.collection('workspaces').doc(workspaceId).update({ defaultAccountMappings: { ar: id(`ar-${suffix}`), ap: id(`ap-${suffix}`), revenue: id(`rev-${suffix}`), expense: id(`exp-${suffix}`), cash: id(`cash-${suffix}`) } });
      await getCtx().seedAccount(workspaceId, id(`ar-${suffix}`), '1100', 'Accounts Receivable', 'Asset', 'Current Asset');
      await getCtx().seedAccount(workspaceId, id(`ap-${suffix}`), '2000', 'Accounts Payable', 'Liability', 'Current Liability');
      await getCtx().seedAccount(workspaceId, id(`rev-${suffix}`), '4000', 'Sales Revenue', 'Revenue', 'Revenue');
      await getCtx().seedAccount(workspaceId, id(`exp-${suffix}`), '5000', 'Expense', 'Expense', 'Expense');
      await getCtx().seedAccount(workspaceId, id(`cash-${suffix}`), '1000', 'Cash', 'Asset', 'Cash');
      const put = (table: string, key: string, data: Record<string, unknown>) => db.collection(table).doc(id(key)).set({
        id: id(key), workspaceId, ...(data.kind === 'task' ? {} : { uid }), currency: TEST_CURRENCY,
        createdAt: '2026-11-10T00:00:00.000Z', ...data,
      });
      await put('customers', `cust-${suffix}`, { name: 'Client', status: 'active' });
      await put('vendors', `vend-${suffix}`, { name: 'Supplier', status: 'active' });
      await put('invoices', `inv-${suffix}`, {
        customerId: id(`cust-${suffix}`), invoiceNumber: `INV-${suffix}`, status: 'draft', date: '2026-11-10',
        totalAmountCents: 15000, subtotalCents: 15000, amountPaidCents: 0, lines: [],
      });
      await put('bills', `bill-${suffix}`, {
        vendorId: id(`vend-${suffix}`), billNumber: `BILL-${suffix}`, status: 'draft', date: '2026-11-10',
        totalAmountCents: 15000, subtotalCents: 15000, amountPaidCents: 0, lines: [],
      });
      await put('payments', `pay-${suffix}`, { customerId: id(`cust-${suffix}`), direction: 'received', status: 'completed', amountCents: 15000, unappliedCents: 15000, allocations: [], paymentDate: '2026-11-10' });
      await put('bankLines', `bank-${suffix}`, { date: '2026-11-10', status: 'unmatched', amountCents: 15000 });
      await put('transactions', `tx-${suffix}`, { date: '2026-11-10', status: 'draft', description: 'Draft entry', entries: [] });
      await put('documents', `att-${suffix}`, { name: 'Receipt.pdf', mimeType: 'application/pdf', fileUrl: 'data:application/pdf;base64,JVBERi0xLjcKJSVFT0Y=', linkedCollection: 'bills', linkedId: id(`bill-${suffix}`) });
      await put('documents', `task-${suffix}`, { kind: 'task', title: 'Close books', status: 'open', assignee: uid, createdBy: uid });
      await put('clientQueries', `query-${suffix}`, { transactionId: id(`tx-${suffix}`), askedBy: uid, question: 'Receipt please', status: 'open', messages: [] });
    }
  });

  // Raw SQL includes persisted JSON, audit/outbox rows and both books, not a mocked cache.
  async function snapshot() {
    const { db, wsA, wsB } = getCtx();
    const result: Record<string, unknown> = {
      workspaces: (await db.pool.query('SELECT * FROM public."workspaces" WHERE id = ANY($1::text[]) ORDER BY id', [[wsA, wsB]])).rows,
    };
    for (const table of [...tables, 'chartAccounts', 'auditLogs', 'outboxEvents', 'numberingSeries', 'notifications']) {
      result[table] = (await db.pool.query(`SELECT * FROM public."${table}" WHERE workspace_id = ANY($1::text[]) ORDER BY id`, [[wsA, wsB]])).rows;
    }
    return result;
  }

  it('refuses foreign objects and mixed parents in seven record classes (including tasks and queries) without changing either book', async () => {
    const ctx = getCtx();
    const attempts: Array<[string, Record<string, unknown>]> = [
      ['invoice.update', { id: id('inv-b'), data: { customerId: id('cust-a'), notes: 'hijack' } }],
      ['invoice.delete', { id: id('inv-b') }],
      ['bill.update', { id: id('bill-b'), data: { vendorId: id('vend-a'), notes: 'hijack' } }],
      ['bill.delete', { id: id('bill-b') }],
      ['payment.apply', { paymentId: id('pay-a'), date: '2026-11-15', allocations: [{ documentId: id('inv-b'), documentType: 'invoice', amountCents: 5000 }] }],
      ['payment.apply', { paymentId: id('pay-b'), date: '2026-11-15', allocations: [{ documentId: id('inv-a'), documentType: 'invoice', amountCents: 5000 }] }],
      ['payment.void', { paymentId: id('pay-b'), date: '2026-11-15', reason: 'cross-tenant void' }],
      ['reconciliations.bankline', { id: id('bank-b'), data: { status: 'matched', matchedTransactionId: id('tx-a') } }],
      ['reconciliations.banklinepay', { id: id('bank-b'), allocations: [{ documentId: id('inv-a'), documentType: 'invoice', amountCents: 5000 }] }],
      ['journal.delete', { id: id('tx-b') }],
      ['journal.edit', { id: id('tx-b'), partialUpdate: { description: 'hijack' } }],
      ['document.save', { name: 'Receipt.pdf', fileUrl: 'data:application/pdf;base64,JVBERi0xLjcKJSVFT0Y=', mimeType: 'application/pdf', linkedCollection: 'bills', linkedId: id('bill-b') }],
      ['document.remove', { id: id('att-b') }],
      ['tasks.status', { taskId: id('task-b'), status: 'done' }],
      ['query.reply', { queryId: id('query-b'), text: 'cross-tenant reply' }],
    ];
    for (const [name, input] of attempts) {
      const definition = commandRegistry.get(name);
      assert.ok(definition, name);
      assert.equal(definition.input.safeParse(input).success, true, `${name}: valid schema required`);
      const before = await snapshot();
      const response = await command(ctx, name, input);
      if (name === 'document.save') {
        assert.equal(response.status, 409, response.text);
        assert.equal((response.json as { code?: string }).code, 'LINK_TARGET_NOT_FOUND', response.text);
      } else {
        assert.ok([403, 404].includes(response.status), `${name}: expected ownership refusal, got ${response.status}: ${response.text}`);
      }
      assert.deepEqual(await snapshot(), before, `${name}: neither book, audit, outbox nor numbering may change`);
    }
  });

  it('allows an owner task update and persisted reply, but refuses viewer, outsider and anonymous writes', async () => {
    const ctx = getCtx();
    const input = { taskId: id('task-a'), status: 'done' };
    for (const token of [ctx.tokens.viewerA, ctx.tokens.ownerB, '']) {
      const before = await snapshot();
      const response = await command(ctx, 'tasks.status', input, token);
      assert.ok([401, 403, 404].includes(response.status), `${response.status}: ${response.text}`);
      assert.deepEqual(await snapshot(), before);
    }
    const updated = await command(ctx, 'tasks.status', input);
    assert.equal(updated.status, 200, updated.text);
    assert.equal((await ctx.db.collection('documents').doc(id('task-a')).get()).data()?.status, 'done');
    const reply = await command(ctx, 'query.reply', { queryId: id('query-b'), text: 'Authorized reply' }, ctx.tokens.ownerB, ctx.wsB);
    assert.equal(reply.status, 200, reply.text);
    const stored = (await ctx.db.collection('clientQueries').doc(id('query-b')).get()).data();
    assert.match(JSON.stringify(stored?.messages), /Authorized reply/);
    for (const [name, table, key] of [['invoice.update', 'invoices', 'inv-b'], ['bill.update', 'bills', 'bill-b']] as const) {
      const allowed = await command(ctx, name, { id: id(key), data: { dueDate: '2026-12-15' } }, ctx.tokens.ownerB, ctx.wsB);
      assert.equal(allowed.status, 200, allowed.text);
      assert.equal((await ctx.db.collection(table).doc(id(key)).get()).data()?.dueDate, '2026-12-15');
    }
  });
});
