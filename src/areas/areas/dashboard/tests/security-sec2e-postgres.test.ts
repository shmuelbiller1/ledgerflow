/** SEC-2e follow-up: real HTTP, ES256 and PostgreSQL, not an executor mock. */
import assert from 'node:assert/strict';
import { afterEach, before, it } from 'node:test';
import { describePostgresEs256, type Es256LiveContext } from './helpers/es256LiveHarness';
import { TEST_CURRENCY } from './helpers/testCurrency';
import { makeApiKey, request, withServer } from './helpers/secHarness';
import { pdfGenerationLimiter } from '../server/middleware/rateLimiters';
import { API_KEY_SCOPE_IDS } from '../lib/apiScopes';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { domainEventBus, flushScheduledOutboxDrains } from '../server/events/outboxDispatcher';

const tables = ['customers', 'vendors', 'invoices', 'bills', 'creditNotes', 'vendorCredits', 'payments', 'bankLines', 'transactions', 'documents', 'assets', 'clientQueries'];

describePostgresEs256('SEC-2e: persisted wrong-object and parent-child HTTP refusals', 'sec2epg', [], [...tables, 'apiKeys', 'paymentAllocations', 'allocationOperations'], getCtx => {
  const id = (key: string) => `${getCtx().wsA}_${key}`;
  const command = (ctx: Es256LiveContext, name: string, input: Record<string, unknown>, token = ctx.tokens.ownerA, workspaceId = ctx.wsA) =>
    ctx.call('POST', `/api/v1/commands/${name}`, token, { workspaceId, input });

  // Successful controls schedule real detached delivery. Finish it before the
  // next test's strict snapshots and before the harness removes its workspace.
  afterEach(flushScheduledOutboxDrains);

  let fullKey = '';
  let readKey = '';
  before(async () => {
    const { db, wsA, wsB, uids } = getCtx();
    fullKey = await makeApiKey(db, `lf_id_${wsA}_full`, wsA, uids.ownerA, [...API_KEY_SCOPE_IDS]);
    readKey = await makeApiKey(db, `lf_id_${wsA}_read`, wsA, uids.ownerA, API_KEY_SCOPE_IDS.filter(scope => scope.startsWith('read:')));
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
        amountCents: 15000, totalAmountCents: 15000, subtotalCents: 15000, amountPaidCents: 0, lines: [],
      });
      await put('bills', `bill-${suffix}`, {
        vendorId: id(`vend-${suffix}`), billNumber: `BILL-${suffix}`, status: 'draft', date: '2026-11-10',
        amountCents: 15000, totalAmountCents: 15000, subtotalCents: 15000, amountPaidCents: 0, lines: [],
      });
      await put('creditNotes', `credit-${suffix}`, { customerId: id(`cust-${suffix}`), status: 'draft', date: '2026-11-10', amountCents: 15000, remainingCents: 15000 });
      await put('vendorCredits', `vendor-credit-${suffix}`, { vendorId: id(`vend-${suffix}`), status: 'draft', date: '2026-11-10', amountCents: 15000, remainingCents: 15000 });
      await put('payments', `pay-${suffix}`, { customerId: id(`cust-${suffix}`), direction: 'received', status: 'completed', amountCents: 15000, unappliedCents: 15000, allocations: [], paymentDate: '2026-11-10' });
      await put('bankLines', `bank-${suffix}`, { date: '2026-11-10', status: 'pending', amountCents: 15000, accountId: id(`cash-${suffix}`) });
      await put('transactions', `tx-${suffix}`, { date: '2026-11-10', status: 'draft', description: 'Draft entry', entries: [] });
      await put('documents', `att-${suffix}`, { name: 'Receipt.pdf', mimeType: 'application/pdf', fileUrl: 'data:application/pdf;base64,JVBERi0xLjcKJSVFT0Y=', linkedCollection: 'bills', linkedId: id(`bill-${suffix}`) });
      await put('documents', `task-${suffix}`, { kind: 'task', title: 'Close books', status: 'open', assignee: uid, createdBy: uid });
      await put('clientQueries', `query-${suffix}`, { transactionId: id(`tx-${suffix}`), askedBy: uid, question: 'Receipt please', status: 'open', messages: [] });
    }
  });

  // Raw SQL includes persisted JSON, audit/outbox rows and both books, not a mocked cache.
  async function snapshot(reader: Pick<Es256LiveContext['db']['pool'], 'query'> = getCtx().db.pool) {
    const { wsA, wsB } = getCtx();
    const result: Record<string, unknown> = {
      workspaces: (await reader.query('SELECT * FROM public."workspaces" WHERE id = ANY($1::text[]) ORDER BY id', [[wsA, wsB]])).rows,
    };
    for (const table of [...tables, 'chartAccounts', 'auditLogs', 'outboxEvents', 'numberingSeries', 'notifications', 'paymentAllocations', 'allocationOperations', 'idempotencyKeys']) {
      result[table] = (await reader.query(`SELECT * FROM public."${table}" WHERE workspace_id = ANY($1::text[]) ORDER BY id`, [[wsA, wsB]])).rows;
    }
    return result;
  }

  function attemptsFor(target: 'a' | 'b'): Array<[string, Record<string, unknown>]> {
    return [
      ['invoice.update', { id: id(`inv-${target}`), data: { customerId: id('cust-a'), notes: 'hijack' } }],
      ['invoice.delete', { id: id(`inv-${target}`) }],
      ['bill.update', { id: id(`bill-${target}`), data: { vendorId: id('vend-a'), notes: 'hijack' } }],
      ['bill.delete', { id: id(`bill-${target}`) }],
      ['payment.apply', { paymentId: id('pay-a'), date: '2026-11-15', allocations: [{ documentId: id(`inv-${target}`), documentType: 'invoice', amountCents: 5000 }] }],
      ['payment.apply', { paymentId: id(`pay-${target}`), date: '2026-11-15', allocations: [{ documentId: id('inv-a'), documentType: 'invoice', amountCents: 5000 }] }],
      ['payment.void', { paymentId: id(`pay-${target}`), date: '2026-11-15', reason: 'cross-tenant void' }],
      ['reconciliations.bankline', { id: id(`bank-${target}`), data: { status: 'matched', matchedTransactionId: id('tx-a') } }],
      ['reconciliations.banklinepay', { id: id(`bank-${target}`), allocations: [{ documentId: id('inv-a'), documentType: 'invoice', amountCents: 5000 }] }],
      ['journal.delete', { id: id(`tx-${target}`) }],
      ['journal.edit', { id: id(`tx-${target}`), partialUpdate: { description: 'hijack' } }],
      ['document.save', { name: 'Receipt.pdf', fileUrl: 'data:application/pdf;base64,JVBERi0xLjcKJSVFT0Y=', mimeType: 'application/pdf', linkedCollection: 'bills', linkedId: id(`bill-${target}`) }],
      ['document.remove', { id: id(`att-${target}`) }],
      ['tasks.status', { taskId: id(`task-${target}`), status: 'done' }],
      ['query.reply', { queryId: id(`query-${target}`), text: 'cross-tenant reply' }],
    ];
  }

  it('refuses foreign objects and mixed parents in seven record classes (including tasks and queries) without changing either book', async () => {
    const ctx = getCtx();
    for (const [name, input] of attemptsFor('b')) {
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

  it('document.save refuses arbitrary collections and missing link targets at the persisted command boundary', async () => {
    const ctx = getCtx();
    const before = await snapshot();
    const invalidCollection = await command(ctx, 'document.save', {
      name: 'unknown-table.pdf', fileUrl: 'data:application/pdf;base64,JVBERi0xLjcKJSVFT0Y=', mimeType: 'application/pdf',
      linkedCollection: 'apiKeys', linkedId: id('full'),
    });
    assert.equal(invalidCollection.status, 400, invalidCollection.text);
    const missingTarget = await command(ctx, 'document.save', {
      name: 'orphan.pdf', fileUrl: 'data:application/pdf;base64,JVBERi0xLjcKJSVFT0Y=', mimeType: 'application/pdf',
      linkedCollection: 'bills', linkedId: id('missing-parent'),
    });
    assert.equal(missingTarget.status, 409, missingTarget.text);
    assert.equal((missingTarget.json as { code?: string }).code, 'LINK_TARGET_NOT_FOUND');
    assert.deepEqual(await snapshot(), before, 'invalid collections and missing parents leave persisted documents and audit rows unchanged');
  });

  it('asset posting inputs are immutable through record.save once active, and a removed creator loses effective access', async () => {
    const ctx = getCtx();
    const assetId = id('active-asset');
    await ctx.db.collection('assets').doc(assetId).set({
      id: assetId, workspaceId: ctx.wsA, uid: ctx.uids.ownerA, name: 'Press', status: 'active', purchaseDate: '2025-01-01',
      purchasePriceCents: 125_000, salvageValueCents: 5_000, usefulLifeYears: 5,
      depreciationMethod: 'straight-line', assetAccountId: id('ar-a'),
      expenseAccountId: id('expense-dep'), accumulatedAccountId: id('accum-dep'),
    });
    for (const data of [
      { purchaseDate: '2026-01-01' }, { purchasePriceCents: 99_000 }, { salvageValueCents: 0 }, { usefulLifeYears: 10 },
      { depreciationMethod: 'declining-balance' }, { assetAccountId: id('cash-a') },
      { expenseAccountId: id('expense-other') }, { accumulatedAccountId: id('accum-other') },
    ]) {
      const before = await snapshot();
      const result = await command(ctx, 'record.save', { collection: 'assets', id: assetId, data });
      assert.equal(result.status, 409, result.text);
      assert.deepEqual(await snapshot(), before, `blocked accounting change persisted: ${JSON.stringify(data)}`);
    }
    const viewerAttempt = await command(ctx, 'record.save', { collection: 'assets', id: assetId, data: { purchasePriceCents: 1 } }, ctx.tokens.viewerA);
    assert.equal(viewerAttempt.status, 403, viewerAttempt.text);
    const foreignAssetId = id('foreign-asset');
    await ctx.db.collection('assets').doc(foreignAssetId).set({ id: foreignAssetId, workspaceId: ctx.wsB, name: 'Foreign', status: 'active' });
    const foreignAttempt = await command(ctx, 'record.save', { collection: 'assets', id: foreignAssetId, data: { purchasePriceCents: 1 } });
    assert.equal(foreignAttempt.status, 404, foreignAttempt.text);
    assert.equal((await ctx.db.collection('assets').doc(foreignAssetId).get()).data()?.workspaceId, ctx.wsB);
    const asset = (await ctx.db.collection('assets').doc(assetId).get()).data();
    assert.deepEqual([asset?.purchaseDate, asset?.purchasePriceCents, asset?.salvageValueCents, asset?.usefulLifeYears, asset?.assetAccountId], ['2025-01-01', 125_000, 5_000, 5, id('ar-a')]);

    const workspaceRef = ctx.db.collection('workspaces').doc(ctx.wsA);
    const originalWorkspace = (await workspaceRef.get()).data()!;
    const owners = { ...(originalWorkspace.roles as Record<string, string>), [ctx.uids.accountantA]: 'owner' };
    await workspaceRef.update({ roles: owners, members: [...new Set([...(originalWorkspace.members as string[]), ctx.uids.accountantA])] });
    try {
      const removed = await command(ctx, 'workspace.removemember', { memberUid: ctx.uids.ownerA });
      assert.equal(removed.status, 200, removed.text);
      const updated = (await workspaceRef.get()).data()!;
      assert.equal(updated.uid, ctx.uids.accountantA, 'the workspace creator identity transfers to the existing co-owner');
      assert.equal((updated.members as string[]).includes(ctx.uids.ownerA), false);
      assert.equal((updated.roles as Record<string, string>)[ctx.uids.ownerA], undefined);
      const formerCreator = await command(ctx, 'workspace.settings', { timezone: 'UTC' }, ctx.tokens.ownerA);
      assert.equal(formerCreator.status, 403, 'the removed creator no longer passes workspace membership/owner checks');
    } finally {
      await workspaceRef.update({ uid: originalWorkspace.uid, members: originalWorkspace.members, roles: originalWorkspace.roles });
      // Re-issue the keys the removal revoked so the tests after this one can use them.
      fullKey = await makeApiKey(ctx.db, `lf_id_${ctx.wsA}_full`, ctx.wsA, ctx.uids.ownerA, [...API_KEY_SCOPE_IDS]);
      readKey = await makeApiKey(ctx.db, `lf_id_${ctx.wsA}_read`, ctx.wsA, ctx.uids.ownerA, API_KEY_SCOPE_IDS.filter(scope => scope.startsWith('read:')));
    }
  });

  it('document posting strips direct amountPaidCents writes and refuses caller-created paid states', async () => {
    const ctx = getCtx();
    const invId = id('inv-a');
    const amountOnly = await command(ctx, 'document.post', {
      collection: 'invoices', docId: invId, action: 'update', data: { amountPaidCents: 12_000 },
    });
    assert.equal(amountOnly.status, 200, amountOnly.text);
    await flushScheduledOutboxDrains();
    const persisted = (await ctx.db.collection('invoices').doc(invId).get()).data();
    assert.notEqual(persisted?.amountPaidCents, 12_000, 'caller-supplied payment amount is stripped');
    assert.equal(persisted?.status, 'draft');

    const beforePaidTransition = await snapshot();
    const paid = await command(ctx, 'document.post', {
      collection: 'invoices', docId: invId, action: 'update', data: { status: 'paid', amountPaidCents: 15_000 },
    });
    assert.equal(paid.status, 409, paid.text);
    assert.deepEqual(await snapshot(), beforePaidTransition, 'paid status changes only from an actual settlement operation');

    const newPaidBill = await command(ctx, 'document.post', {
      collection: 'bills', docId: id('forged-paid-bill'), action: 'create', data: {
        number: 'FORGED-PAID', date: '2026-11-20', status: 'paid', currency: TEST_CURRENCY,
        amountCents: 15_000, amountPaidCents: 15_000,
      },
    });
    assert.equal(newPaidBill.status, 409, newPaidBill.text);
    assert.equal((await ctx.db.collection('bills').doc(id('forged-paid-bill')).get()).exists, false);
  });

  it('refuses another workspace\'s party on estimates, plain records and payments, and writes nothing', async () => {
    const ctx = getCtx();
    const { createApp } = await import('../../server');
    await withServer(createApp, async base => {
      const attempts: Array<[string, Record<string, unknown>]> = [
        ['estimate.save', { number: id('est-foreign'), customerId: id('cust-b'), customerName: 'Client', date: '2026-11-10', expiryDate: '2026-12-10', amountCents: 15000, currency: TEST_CURRENCY }],
        ['record.save', { collection: 'projects', id: id('project-foreign'), data: { name: 'Job', customerId: id('cust-b') } }],
        ['record.save', { collection: 'projects', id: id('project-foreign-vendor'), data: { name: 'Job two', vendorId: id('vend-b') } }],
        ['payment.receive', { amountCents: 15000, paymentDate: '2026-11-15', cashAccountId: id('cash-a'), offsetAccountId: id('ar-a'), customerId: id('cust-b'), paymentMethod: 'bank_transfer', allocations: [] }],
      ];
      for (const [name, input] of attempts) {
        const before = await snapshot();
        const result = await request(base, 'POST', `/api/v1/commands/${name}`, ctx.tokens.ownerA, { workspaceId: ctx.wsA, input });
        assert.ok([400, 403, 404, 409].includes(result.status), `${name}: ${result.status} ${result.text}`);
        assert.match(result.text, /another workspace|not found|not in the selected workspace|referenced party/i, `${name}: ${result.text}`);
        assert.deepEqual(await snapshot(), before, name);
      }
    });
  });

  it('does not let a permitted local child acquire a foreign customer, vendor, transaction or attachment parent', async () => {
    const ctx = getCtx();
    const { createApp } = await import('../../server');
    await withServer(createApp, async base => {
      const swaps: Array<[string, Record<string, unknown>]> = [
        ['invoice.update', { id: id('inv-a'), data: { customerId: id('cust-b') } }],
        ['bill.update', { id: id('bill-a'), data: { vendorId: id('vend-b') } }],
        ['reconciliations.bankline', { id: id('bank-a'), data: { status: 'matched', matchedTransactionId: id('tx-b') } }],
        ['document.save', { id: id('att-a'), linkedCollection: 'bills', linkedId: id('bill-b') }],
      ];
      for (const [name, input] of swaps) {
        for (const token of [ctx.tokens.ownerA, fullKey]) {
          const before = await snapshot();
          const result = await request(base, 'POST', `/api/v1/commands/${name}`, token, { workspaceId: ctx.wsA, input });
          if (name === 'document.save') {
            assert.equal(result.status, 409, result.text);
            assert.equal((result.json as { code?: string }).code, 'LINK_TARGET_NOT_FOUND');
          } else {
            assert.ok([403, 404].includes(result.status), `${name}: ${result.status} ${result.text}`);
          }
          assert.deepEqual(await snapshot(), before, name);
        }
      }
    });
  });

  it('settles a deliberately blocked successful delivery before taking a refusal baseline', { timeout: 15000 }, async t => {
    const ctx = getCtx();
    const { createApp } = await import('../../server');
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { started = resolve; });
    const unsubscribe = domainEventBus.subscribe('*', `sec2e-barrier-${ctx.wsA}`, async envelope => {
      if (envelope.workspaceId !== ctx.wsA) return;
      started();
      await gate;
    });
    try {
      await withServer(createApp, async base => {
        const permitted = await request(base, 'POST', '/api/v1/commands/invoice.update', fullKey, {
          workspaceId: ctx.wsA, input: { id: id('inv-a'), data: { dueDate: '2026-12-19' } },
        });
        assert.equal(permitted.status, 200, permitted.text);
        let onAbort!: () => void;
        const cancelled = new Promise<never>((_resolve, reject) => {
          onAbort = () => reject(t.signal.reason ?? new Error('Delivery wait cancelled'));
          t.signal.addEventListener('abort', onAbort, { once: true });
          if (t.signal.aborted) onAbort();
        });
        try {
          await Promise.race([entered, cancelled]);
        } finally {
          t.signal.removeEventListener('abort', onAbort);
        }
        const pending = (await ctx.db.collection('outboxEvents').where('workspaceId', '==', ctx.wsA).get()).docs;
        assert.ok(pending.some(row => row.data()?.status === 'processing'), 'HTTP success must leave the gated real delivery in flight');
        const drained = flushScheduledOutboxDrains();
        release();
        await drained;
        const delivered = (await ctx.db.collection('outboxEvents').where('workspaceId', '==', ctx.wsA).get()).docs;
        assert.ok(delivered.length > 0);
        assert.ok(delivered.every(row => row.data()?.status === 'delivered'), 'the real subscriber must complete, not be disabled');
        const before = await snapshot();
        const refused = await request(base, 'POST', '/api/v1/commands/invoice.update', fullKey, {
          workspaceId: ctx.wsA, input: { id: id('inv-a'), data: { customerId: id('cust-b') } },
        });
        assert.equal(refused.status, 403, refused.text);
        assert.deepEqual(await snapshot(), before, 'a refused command must still preserve every outbox field and all book effects');
      });
    } finally {
      release();
      await flushScheduledOutboxDrains();
      unsubscribe();
    }
  });

  it('refuses foreign party substitution on all four document families through command and legacy saves, with permitted local controls', async () => {
    const ctx = getCtx();
    const { createApp } = await import('../../server');
    const families = [
      ['invoices', 'inv-a', 'customerId', 'cust'], ['bills', 'bill-a', 'vendorId', 'vend'],
      ['creditNotes', 'credit-a', 'customerId', 'cust'], ['vendorCredits', 'vendor-credit-a', 'vendorId', 'vend'],
    ] as const;
    // The document router shares a PDF limiter. Isolate each independent legacy
    // matrix rather than raise the production limit or accept a rate refusal.
    for (const legacy of [false, true]) {
      pdfGenerationLimiter.resetKey('127.0.0.1');
      await withServer(createApp, async base => {
        for (const [collection, key, field, parent] of families) {
          if (legacy) pdfGenerationLimiter.resetKey('127.0.0.1');
          for (const action of ['create', 'update'] as const) {
            for (const token of [ctx.tokens.ownerA, fullKey]) {
              const data = { ...(await ctx.db.collection(collection).doc(id(key)).get()).data(), [field]: id(`${parent}-b`) };
              const docId = action === 'create' ? id(`foreign-new-${collection}`) : id(key);
              const before = await snapshot();
              const response = legacy
                ? await request(base, 'POST', `/api/v1/documents/${collection}/${docId}/post`, token, { workspaceId: ctx.wsA, action, data })
                : await request(base, 'POST', '/api/v1/commands/document.post', token, { workspaceId: ctx.wsA, input: { collection, docId, action, data } });
              assert.equal(response.status, 403, `${collection}/${action}: ${response.text}`);
              assert.deepEqual(await snapshot(), before, `${collection}/${action}: all writes roll back`);
            }
          }
          const date = legacy ? '2026-11-12' : '2026-11-11';
          assert.notEqual((await ctx.db.collection(collection).doc(id(key)).get()).data()?.date, date);
          const data = { [field]: id(`${parent}-a`), date };
          const permitted = legacy
            ? await request(base, 'POST', `/api/v1/documents/${collection}/${id(key)}/post`, ctx.tokens.ownerA, { workspaceId: ctx.wsA, action: 'update', data })
            : await request(base, 'POST', '/api/v1/commands/document.post', fullKey, { workspaceId: ctx.wsA, input: { collection, docId: id(key), action: 'update', data } });
          assert.equal(permitted.status, 200, permitted.text);
          // HTTP success intentionally does not await outbox delivery. Quiesce
          // this successful control before the next family's refusal baseline;
          // never exclude delivery fields or tolerate changes after a refusal.
          await flushScheduledOutboxDrains();
          const persisted = (await ctx.db.collection(collection).doc(id(key)).get()).data();
          assert.equal(persisted?.[field], id(`${parent}-a`));
          assert.equal(persisted?.date, date, `${collection}: ${legacy ? 'legacy' : 'command'} patch must persist`);
        }
      });
    }
  });

  it('rereads an unchanged party reference inside commit, after a valid preflight', async () => {
    const ctx = getCtx();
    const { prepareDocumentPost, commitPreparedDocumentPost } = await import('../server/services/documentPostService');
    const customer = ctx.db.collection('customers').doc(id('cust-a'));
    const user = { uid: ctx.uids.ownerA, email: 'owner@sec2e.test' };
    const prepared = await prepareDocumentPost(ctx.db, user, { collection: 'invoices', docId: id('inv-a'), workspaceId: ctx.wsA, action: 'update', data: { dueDate: '2026-12-21' } });
    // Simulate authority changing between prepare and commit. The payload does
    // not resend customerId, so validating only the patch cannot catch this.
    await customer.update({ workspaceId: ctx.wsB });
    try {
      const before = await snapshot();
      await assert.rejects(commitPreparedDocumentPost(ctx.db, user, prepared), (error: unknown) =>
        error instanceof Error && 'status' in error && error.status === 403 && /referenced party/.test(error.message));
      assert.deepEqual(await snapshot(), before);
    } finally {
      await customer.update({ workspaceId: ctx.wsA });
    }
  });

  function assertWorkspaceScopeDenial(response: { status: number; json: unknown; text: string }) {
    assert.equal(response.status, 403, response.text);
    assert.match(String((response.json as { message?: unknown }).message), /^Forbidden: This action requires 'write:workspaces' scope permission\./);
  }

  it('checks key ownership where supported and explicitly identifies person-only workspace scope denials', async () => {
    const ctx = getCtx();
    for (const [name, input] of attemptsFor('b')) {
      const before = await snapshot();
      const response = await command(ctx, name, input, fullKey);
      if (['tasks.status', 'query.reply', 'document.remove'].includes(name)) {
        // No issued API key has write:workspaces. This is scope evidence,
        // not proof that its handler inspected the foreign target.
        assertWorkspaceScopeDenial(response);
      } else {
        assert.doesNotMatch(response.text, /scope permission/);
        assert.ok([403, 404].includes(response.status) || (name === 'document.save' && response.status === 409 && (response.json as { code?: string }).code === 'LINK_TARGET_NOT_FOUND'), `${name}: ${response.status}: ${response.text}`);
      }
      assert.deepEqual(await snapshot(), before, name);
    }
  });

  it('refuses signed-out and read-only-key writes at every command and viewer writes where the product is read-only', async () => {
    const ctx = getCtx();
    for (const [name, input] of attemptsFor('a')) {
      for (const [label, token, expected] of [['anonymous', '', 401], ['read-only key', readKey, 403], ['viewer', ctx.tokens.viewerA, 403]] as const) {
        // Members may reply to a conversation. Do not turn that intentional permission into a fake denial.
        if (label === 'viewer' && name === 'query.reply') continue;
        const before = await snapshot();
        const response = await command(ctx, name, input, token);
        assert.equal(response.status, expected, `${label} ${name}: ${response.text}`);
        assert.deepEqual(await snapshot(), before, `${label} ${name}`);
      }
    }
  });

  function legacyAttempts(target: 'a' | 'b'): Array<[string, string, Record<string, unknown>]> {
    const { wsA } = getCtx();
    return [
      ['POST', `/api/v1/documents/invoices/${id(`inv-${target}`)}/post`, { workspaceId: wsA, action: 'update', data: { customerId: id('cust-a'), dueDate: '2026-12-16' } }],
      ['POST', `/api/v1/documents/bills/${id(`bill-${target}`)}/post`, { workspaceId: wsA, action: 'update', data: { vendorId: id('vend-a'), dueDate: '2026-12-16' } }],
      ['POST', `/api/v1/payments/${id(`pay-${target}`)}/apply`, { workspaceId: wsA, date: '2026-11-15', allocations: [{ documentId: id('inv-a'), documentType: 'invoice', amountCents: 5000 }] }],
      ['POST', `/api/v1/payments/${id(`pay-${target}`)}/void`, { workspaceId: wsA, date: '2026-11-15', reason: 'Wrong tenant' }],
      ['PATCH', `/api/v1/transactions/bank-lines/${id(`bank-${target}`)}`, { workspaceId: wsA, notes: 'Wrong tenant' }],
      ['POST', `/api/v1/transactions/bank-lines/${id(`bank-${target}`)}/pay`, { workspaceId: wsA, allocations: [{ documentId: id('inv-a'), documentType: 'invoice', amountCents: 5000 }] }],
      ['PUT', `/api/v1/transactions/${id(`tx-${target}`)}`, { workspaceId: wsA, partialUpdate: { description: 'Wrong tenant' } }],
      ['DELETE', `/api/v1/transactions/${id(`tx-${target}`)}`, { workspaceId: wsA }],
      ['DELETE', `/api/v1/workspaces/${wsA}/attachments/${id(`att-${target}`)}`, {}],
      ['PATCH', `/api/v1/workspaces/${wsA}/tasks/${id(`task-${target}`)}`, { status: 'done' }],
      ['POST', `/api/v1/workspaces/${wsA}/queries/${id(`query-${target}`)}/reply`, { text: 'Wrong tenant' }],
    ];
  }

  it('legacy HTTP doors preserve target ownership for sessions and scoped keys, not just command URLs', async () => {
    pdfGenerationLimiter.resetKey('127.0.0.1');
    const ctx = getCtx();
    const { createApp } = await import('../../server');
    // Each mounted app retains the real 100/minute abuse limiter. Use an isolated
    // instance for this independent matrix rather than disabling it or accepting 429.
    await withServer(createApp, async base => {
      for (const [method, path, body] of legacyAttempts('b')) {
        for (const [label, token] of [['owner', ctx.tokens.ownerA], ['full key', fullKey]] as const) {
          const before = await snapshot();
          const response = await request(base, method, path, token, body);
          if (label === 'full key' && path.startsWith('/api/v1/workspaces/')) {
            assertWorkspaceScopeDenial(response);
          } else {
            assert.doesNotMatch(response.text, /scope permission/);
            assert.ok([403, 404].includes(response.status), `${label} ${method} ${path}: ${response.status} ${response.text}`);
          }
          assert.deepEqual(await snapshot(), before, `${label} ${method} ${path}`);
        }
      }
      for (const [method, path, body] of legacyAttempts('a')) {
        for (const [label, token, expected] of [['anonymous', '', 401], ['read-only key', readKey, 403], ['viewer', ctx.tokens.viewerA, 403]] as const) {
          if (label === 'viewer' && path.endsWith('/reply')) continue;
          const before = await snapshot();
          const response = await request(base, method, path, token, body);
          assert.equal(response.status, expected, `${label} ${method} ${path}: ${response.text}`);
          assert.deepEqual(await snapshot(), before, `${label} ${method} ${path}`);
        }
      }
    });
  });

  it('browser SQL and generic RPCs isolate every seeded table for every workspace role in both tenant directions', async () => {
    const ctx = getCtx();
    const before = await snapshot();
    const records = [
      ['customers', 'cust'], ['vendors', 'vend'], ['invoices', 'inv'], ['bills', 'bill'],
      ['creditNotes', 'credit'], ['vendorCredits', 'vendor-credit'],
      ['payments', 'pay'], ['bankLines', 'bank'], ['transactions', 'tx'],
      ['documents', 'att'], ['documents', 'task'], ['clientQueries', 'query'],
    ];
    let writeAttempts = 0;
    for (const [uid, own, foreign] of [
      [ctx.uids.ownerA, 'a', 'b'], [ctx.uids.accountantA, 'a', 'b'],
      [ctx.uids.bookkeeperA, 'a', 'b'], [ctx.uids.viewerA, 'a', 'b'], [ctx.uids.ownerB, 'b', 'a'],
    ]) {
      const client = await ctx.db.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE authenticated');
        await client.query("SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)", [uid, JSON.stringify({ sub: uid, role: 'authenticated', aal: 'aal2' })]);
        for (const [table, key] of records) {
          // #1029: a view-only member reads vendors without bank account numbers, never the full row
          const directory = table === 'vendors' && uid === ctx.uids.viewerA;
          const source = directory ? 'vendorDirectory' : table;
          if (directory) assert.equal((await client.query('SELECT id FROM public.vendors WHERE id = $1', [id(`${key}-${own}`)])).rowCount, 0, 'the full vendor row must be hidden from a viewer');
          const local = await client.query(`SELECT id FROM public."${source}" WHERE id = $1`, [id(`${key}-${own}`)]);
          const hidden = await client.query(`SELECT id FROM public."${source}" WHERE id = $1`, [id(`${key}-${foreign}`)]);
          assert.equal(local.rowCount, 1, `${table}: own row must really be readable`);
          assert.equal(hidden.rowCount, 0, `${table}: known foreign id must be hidden`);
          const target = id(`${key}-${foreign}`);
          const statements: Array<[string, unknown[]]> = [
            [`UPDATE public."${table}" SET data = data || '{"probe":"forbidden"}'::jsonb WHERE id = $1`, [target]],
            [`DELETE FROM public."${table}" WHERE id = $1`, [target]],
            [`INSERT INTO public."${table}" (id,data) VALUES ($1,$2::jsonb)`, [`${target}_forged`, JSON.stringify({ workspaceId: foreign === 'a' ? ctx.wsA : ctx.wsB, uid, status: 'draft' })]],
            ['SELECT public.lf_update($1,$2,$3::jsonb)', [table, target, JSON.stringify({ probe: 'forbidden' })]],
            ['SELECT public.lf_delete($1,$2)', [table, target]],
          ];
          for (const [sql, values] of statements) {
            await client.query('SAVEPOINT denied_attempt');
            try {
              const result = await client.query(sql, values);
              // Hidden DELETE RPCs may also return a harmless no-op; inspect before rollback.
              assert.ok(/^(UPDATE|DELETE)/.test(sql) || sql.startsWith('SELECT public.lf_delete'), `${table}: write RPC/insert unexpectedly returned success`);
              if (/^(UPDATE|DELETE)/.test(sql)) assert.equal(result.rowCount, 0, `${table}: hidden row mutated`);
              // Inspect the same transaction with the privileged test connection before
              // rollback, so a successful RPC cannot hide an unauthorized write in rollback.
              await client.query('RESET ROLE');
              assert.deepEqual(await snapshot(client), before, `${table}: no uncommitted book, audit or outbox mutation may precede rollback`);
              await client.query('SET LOCAL ROLE authenticated');
            } catch (error) {
              const code = (error as { code?: string }).code;
              const hiddenUpdate = sql.startsWith('SELECT public.lf_update') && code === 'P0002' && (error as Error).message.startsWith('No document to update:');
              assert.ok(code === '42501' || hiddenUpdate, `${table}: only permission/hidden-target refusals are evidence, got ${String(code)} ${(error as Error).message}`);
            } finally {
              await client.query('ROLLBACK TO SAVEPOINT denied_attempt');
            }
            writeAttempts++;
          }
        }
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    }
    assert.equal(writeAttempts, 300, 'five roles × twelve record fixtures × five write paths');
    assert.deepEqual(await snapshot(), before, 'rolled-back SQL probes must preserve both books and all effects');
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
    const readAllowed = await ctx.call('GET', `/api/v1/workspaces/${ctx.wsA}/tasks`, readKey);
    assert.equal(readAllowed.status, 200, readAllowed.text);
    assert.match(readAllowed.text, new RegExp(id('task-a')));
    const keyAllowed = await command(ctx, 'invoice.update', { id: id('inv-a'), data: { dueDate: '2026-12-20' } }, fullKey);
    assert.equal(keyAllowed.status, 200, keyAllowed.text);
    assert.equal((await ctx.db.collection('invoices').doc(id('inv-a')).get()).data()?.dueDate, '2026-12-20');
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
  it('anonymous SQL has no book visibility or generic RPC write door', async () => {
    const ctx = getCtx();
    const before = await snapshot();
    const client = await ctx.db.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE anon');
      await client.query("SELECT set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '{}', true)");
      for (const table of tables) {
        await client.query('SAVEPOINT anonymous_read');
        try {
          const result = await client.query(`SELECT id FROM public."${table}" WHERE workspace_id = ANY($1::text[])`, [[ctx.wsA, ctx.wsB]]);
          assert.equal(result.rowCount, 0, `${table}: anonymous books must be invisible`);
        } catch (error) {
          assert.equal((error as { code?: string }).code, '42501');
        } finally {
          await client.query('ROLLBACK TO SAVEPOINT anonymous_read');
        }
        await client.query('SAVEPOINT anonymous_write');
        await assert.rejects(client.query('SELECT public.lf_update($1,$2,$3::jsonb)', [table, id('inv-a'), '{"probe":"anonymous"}']), { code: '42501' });
        await client.query('ROLLBACK TO SAVEPOINT anonymous_write');
      }
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    assert.deepEqual(await snapshot(), before);
  });

  it('permitted legacy and command actions persist, including intentional viewer replies and draft/evidence removal', async () => {
    // The PDF limiter is a module singleton; isolate this test from the preceding
    // document-route probes without changing its production threshold or skipping it.
    pdfGenerationLimiter.resetKey('127.0.0.1');
    const ctx = getCtx();
    const { createApp } = await import('../../server');
    await withServer(createApp, async base => {
      const call = (method: string, path: string, body: unknown, token = ctx.tokens.ownerA) => request(base, method, path, token, body);
      for (const [collection, key] of [['invoices', 'inv-a'], ['bills', 'bill-a']] as const) {
        const result = await call('POST', `/api/v1/documents/${collection}/${id(key)}/post`, { workspaceId: ctx.wsA, action: 'update', data: { dueDate: '2026-12-22' } });
        assert.equal(result.status, 200, result.text);
        assert.equal((await ctx.db.collection(collection).doc(id(key)).get()).data()?.dueDate, '2026-12-22');
      }
      const bank = await call('PATCH', `/api/v1/transactions/bank-lines/${id('bank-a')}`, { workspaceId: ctx.wsA, notes: 'Verified local bank line' });
      assert.equal(bank.status, 200, bank.text);
      assert.equal((await ctx.db.collection('bankLines').doc(id('bank-a')).get()).data()?.notes, 'Verified local bank line');
      const task = await call('PATCH', `/api/v1/workspaces/${ctx.wsA}/tasks/${id('task-a')}`, { status: 'open' });
      assert.equal(task.status, 200, task.text);
      assert.equal((await ctx.db.collection('documents').doc(id('task-a')).get()).data()?.status, 'open');
      const reply = await call('POST', `/api/v1/workspaces/${ctx.wsA}/queries/${id('query-a')}/reply`, { text: 'Viewer may answer this question' }, ctx.tokens.viewerA);
      assert.equal(reply.status, 200, reply.text);
      const messages = (await ctx.db.collection('clientQueries').doc(id('query-a')).get()).data()?.messages;
      assert.match(JSON.stringify(messages), /Viewer may answer this question/);
      const upload = await command(ctx, 'document.save', { name: 'Local receipt.pdf', fileUrl: 'data:application/pdf;base64,JVBERi0xLjcKJSVFT0Y=', mimeType: 'application/pdf', linkedCollection: 'bills', linkedId: id('bill-a') });
      assert.equal(upload.status, 200, upload.text);
      const documentId = (upload.json as { data: { id: string } }).data.id;
      assert.equal((await ctx.db.collection('documents').doc(documentId).get()).data()?.linkedId, id('bill-a'));
      const removed = await call('DELETE', `/api/v1/workspaces/${ctx.wsA}/attachments/${documentId}`, {});
      assert.equal(removed.status, 200, removed.text);
      assert.equal((await ctx.db.collection('documents').doc(documentId).get()).exists, false);
      const txId = id('positive-draft');
      await ctx.db.collection('transactions').doc(txId).set({ id: txId, workspaceId: ctx.wsA, uid: ctx.uids.ownerA, date: '2026-11-10', status: 'draft', type: 'actual', currency: TEST_CURRENCY, description: 'Permitted draft', lines: [{ accountId: id('ar-a'), amountCents: 15000 }, { accountId: id('rev-a'), amountCents: -15000 }] });
      const edited = await call('PUT', `/api/v1/transactions/${txId}`, { workspaceId: ctx.wsA, partialUpdate: { description: 'Permitted correction' } });
      assert.equal(edited.status, 200, edited.text);
      assert.equal((await ctx.db.collection('transactions').doc(txId).get()).data()?.description, 'Permitted correction');
      const deleted = await call('DELETE', `/api/v1/transactions/${txId}`, { workspaceId: ctx.wsA });
      assert.equal(deleted.status, 200, deleted.text);
      assert.equal((await ctx.db.collection('transactions').doc(txId).get()).exists, false);
    });
  });

  it('a real local receipt applies 5000 of 15000 minor units and void restores the invoice and nets its journal to zero', async () => {
    const ctx = getCtx();
    const { createApp } = await import('../../server');
    await withServer(createApp, async base => {
      const call = (name: string, input: Record<string, unknown>) => request(base, 'POST', `/api/v1/commands/${name}`, ctx.tokens.ownerA, { workspaceId: ctx.wsA, input });
      const issued = await call('invoice.update', { id: id('inv-a'), data: { status: 'sent', amountCents: 15000, items: [{ description: 'Service', quantity: 1, unitPriceCents: 15000, amountCents: 15000, accountId: id('rev-a') }] } });
      assert.equal(issued.status, 200, issued.text);
      const received = await call('payment.receive', { amountCents: 15000, paymentDate: '2026-11-15', cashAccountId: id('cash-a'), offsetAccountId: id('ar-a'), customerId: id('cust-a'), paymentMethod: 'bank_transfer', allocations: [] });
      assert.equal(received.status, 200, received.text);
      const paymentId = (received.json as { data: { paymentId: string } }).data.paymentId;
      assert.ok(paymentId);
      const applied = await request(base, 'POST', `/api/v1/payments/${paymentId}/apply`, ctx.tokens.ownerA, { workspaceId: ctx.wsA, date: '2026-11-16', allocations: [{ documentId: id('inv-a'), documentType: 'invoice', amountCents: 5000 }] });
      assert.equal(applied.status, 200, applied.text);
      const invoice = (await ctx.db.collection('invoices').doc(id('inv-a')).get()).data();
      const payment = (await ctx.db.collection('payments').doc(paymentId).get()).data();
      // Hand figures in the books' minor units: 15000 - 5000 = 10000, not a two-decimal conversion.
      assert.equal(invoice?.amountPaidCents, 5000);
      assert.equal(Number(invoice?.amountCents) - Number(invoice?.amountPaidCents), 10000);
      assert.equal(payment?.unappliedCents, 10000);
      const receiptEntries = (await ctx.db.collection('transactions').where('workspaceId', '==', ctx.wsA).where('metadata.paymentId', '==', paymentId).get()).docs.map(d => d.data());
      const receiptNet = new Map<string, number>();
      for (const entry of receiptEntries) {
        assert.equal(entry.currency, TEST_CURRENCY);
        const lines = entry.lines as Array<{ accountId: string; amountCents: number }>;
        assert.equal(lines.reduce((sum, line) => sum + line.amountCents, 0), 0);
        for (const line of lines) receiptNet.set(line.accountId, (receiptNet.get(line.accountId) || 0) + line.amountCents);
      }
      // The whole receipt, not just the applied part, debits cash 15000 and
      // credits receivables 15000. Reversing an incorrect amount must not pass
      // merely because an equally incorrect reversal would later net to zero.
      assert.deepEqual(Object.fromEntries([...receiptNet].sort()), { [id('ar-a')]: -15000, [id('cash-a')]: 15000 });
      const voided = await request(base, 'POST', `/api/v1/payments/${paymentId}/void`, ctx.tokens.ownerA, { workspaceId: ctx.wsA, date: '2026-11-17', reason: 'Positive control reversal' });
      assert.equal(voided.status, 200, voided.text);
      assert.equal((await ctx.db.collection('invoices').doc(id('inv-a')).get()).data()?.amountPaidCents, 0);
      const storedPayment = (await ctx.db.collection('payments').doc(paymentId).get()).data();
      assert.equal(storedPayment?.status, 'void');
      assert.equal(storedPayment?.unappliedCents, 0);
      const entries = (await ctx.db.collection('transactions').where('workspaceId', '==', ctx.wsA).where('metadata.paymentId', '==', paymentId).get()).docs.map(d => d.data());
      assert.ok(entries.length >= 2, 'the real payment posting and its reversal must exist');
      const byAccount = new Map<string, number>();
      for (const entry of entries) {
        assert.equal(entry.currency, TEST_CURRENCY);
        const lines = entry.lines as Array<{ accountId: string; amountCents: number }>;
        assert.equal(lines.reduce((sum, line) => sum + line.amountCents, 0), 0, 'each saved entry balances');
        for (const line of lines) byAccount.set(line.accountId, (byAccount.get(line.accountId) ?? 0) + line.amountCents);
      }
      assert.equal(byAccount.get(id('cash-a')), 0, 'receipt and void net cash to zero');
      assert.equal(byAccount.get(id('ar-a')), 0, 'receipt and void net their AR movement to zero');
      for (const [accountId, total] of byAccount) assert.equal(total, 0, `${accountId}: void must leave no residual movement`);
    });
  });

});
