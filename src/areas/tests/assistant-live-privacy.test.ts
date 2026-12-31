import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from '../server/db/firestore';
import { getRecord, isSensitiveKey, listRecords, redact, redactLiveReport, searchRecords } from '../server/services/sandboxTools';
import { runReadTool } from '../server/routes/sandboxRoutes';

test('live report redaction removes known sensitive keys recursively, not arbitrary text', () => {
  const result = redactLiveReport({ rows: [{ name: 'Vendor', bankDetails: { accountNumber: 'secret' }, contactTaxId: 'tax', BANK_ROUTING: 'routing', nested: { salaryCents: 123, safe: 'ok' } }], description: 'User-authored text is not classified' });
  assert.deepEqual(result, { rows: [{ name: 'Vendor', nested: { safe: 'ok' } }], description: 'User-authored text is not classified' });
});

test('a live assistant world boundary returns only exact single-world records and scopes count', async () => {
  const rows: Record<string, Record<string, unknown>> = {
    a: { workspaceId: 'w', collection: 'transactions', name: 'World A Sale', totalAmountCents: 100, lines: [{ dimensions: { world: 'world-a' } }] },
    b: { workspaceId: 'w', collection: 'transactions', name: 'World B Sale', totalAmountCents: 200, lines: [{ dimensions: { world: 'world-b' } }] },
    mixed: { workspaceId: 'w', collection: 'transactions', name: 'Mixed Sale', totalAmountCents: 300, lines: [{ dimensions: { world: 'world-a' } }, { dimensions: { world: 'world-b' } }] },
    missing: { workspaceId: 'w', collection: 'transactions', name: 'Untagged Sale', totalAmountCents: 400, lines: [{ dimensions: { property: 'p1' } }] },
    invoiceGood: { workspaceId: 'w', collection: 'invoices', number: 'INV-A', amountCents: 100, items: [{ id: 'i1', dimensions: { world: 'world-a' } }] },
    invoiceMixed: { workspaceId: 'w', collection: 'invoices', number: 'INV-MIXED', amountCents: 500, items: [{ id: 'i1', dimensions: { world: 'world-a' } }, { id: 'i2', dimensions: { world: 'world-b' } }] },
    invoiceEmptyLinesMixedItems: { workspaceId: 'w', collection: 'invoices', number: 'INV-LINES-EMPTY', amountCents: 600, lines: [], items: [{ id: 'i1', dimensions: { world: 'world-a' } }, { id: 'i2', dimensions: { world: 'world-b' } }] },
    invoiceDisagreeingLines: { workspaceId: 'w', collection: 'invoices', number: 'INV-LINES-B', amountCents: 700, items: [{ id: 'i1', dimensions: { world: 'world-a' } }], lines: [{ id: 'l1', dimensions: { world: 'world-b' } }] },
    taggedMixed: { workspaceId: 'w', collection: 'customers', name: 'Mixed Tags', tags: ['world:world-b', 'world:world-a'] },
    detailDirectMatchesDimensionDiffers: { workspaceId: 'w', collection: 'transactions', name: 'Detail Conflict Sale', totalAmountCents: 800, lines: [{ worldId: 'world-a', dimensions: { world: 'world-b' } }] },
    detailDimensionMatchesDirectDiffers: { workspaceId: 'w', collection: 'transactions', name: 'Detail Reverse Conflict Sale', totalAmountCents: 900, lines: [{ worldId: 'world-b', dimensions: { world: 'world-a' } }] },
    taggedHeaderUntaggedItem: { workspaceId: 'w', collection: 'invoices', number: 'INV-TAGGED-HEADER', amountCents: 1000, worldId: 'world-a', tags: ['world:world-a'], items: [{ id: 'i1', dimensions: { property: 'p1' } }] },
  };
  const queryFor = (collectionName: string) => {
    const query: Record<string, unknown> = {};
    Object.assign(query, {
      where: () => query,
      orderBy: () => query,
      limit: () => query,
      get: async () => ({ docs: Object.entries(rows).filter(([, data]) => data.collection === collectionName).map(([id, data]) => ({ id, data: () => data })) }),
    });
    return query;
  };
  const db = { collection: (collectionName: string) => ({ ...queryFor(collectionName), doc: (id: string) => ({ get: async () => ({ id, exists: rows[id]?.collection === collectionName, data: () => rows[id] }) }) }) } as unknown as Firestore;
  const result = await listRecords(db, 'w', { collection: 'transactions', count: true }, 'live-assistant', 'world-a');
  assert.deepEqual(result.records.map(row => row.id), ['a']);
  assert.equal(result.total, 1, 'count is computed after world filtering');
  const own = await getRecord(db, 'w', { collection: 'transactions', id: 'a' }, 'live-assistant', 'world-a');
  assert.equal(own.record.name, 'World A Sale');
  await assert.rejects(() => getRecord(db, 'w', { collection: 'transactions', id: 'b' }, 'live-assistant', 'world-a'), /No such record/);
  const searched = await searchRecords(db, 'w', { text: 'Sale', collections: ['transactions'] }, 'live-assistant', 'world-a');
  assert.deepEqual(searched.matches.map(match => match.id), ['a']);
  const invoice = await getRecord(db, 'w', { collection: 'invoices', id: 'invoiceGood' }, 'live-assistant', 'world-a');
  assert.equal(invoice.record.number, 'INV-A');
  await assert.rejects(() => getRecord(db, 'w', { collection: 'invoices', id: 'invoiceMixed' }, 'live-assistant', 'world-a'), /No such record/);
  await assert.rejects(() => getRecord(db, 'w', { collection: 'invoices', id: 'invoiceEmptyLinesMixedItems' }, 'live-assistant', 'world-a'),
    /No such record/, 'an empty lines array must not hide mixed-world items');
  await assert.rejects(() => getRecord(db, 'w', { collection: 'invoices', id: 'invoiceDisagreeingLines' }, 'live-assistant', 'world-a'),
    /No such record/, 'items and lines must agree on the selected world');
  await assert.rejects(() => getRecord(db, 'w', { collection: 'customers', id: 'taggedMixed' }, 'live-assistant', 'world-a'),
    /No such record/, 'a record tagged with two worlds is mixed-world');
  for (const id of ['detailDirectMatchesDimensionDiffers', 'detailDimensionMatchesDirectDiffers']) {
    await assert.rejects(() => getRecord(db, 'w', { collection: 'transactions', id }, 'live-assistant', 'world-a'),
      /No such record/, `conflicting detail world representations must be withheld: ${id}`);
  }
  await assert.rejects(() => getRecord(db, 'w', { collection: 'invoices', id: 'taggedHeaderUntaggedItem' }, 'live-assistant', 'world-a'),
    /No such record/, 'a tagged header must not stand in for an untagged detail item');
  const listedConflicts = await listRecords(db, 'w', { collection: 'transactions', count: true }, 'live-assistant', 'world-a');
  assert.deepEqual(listedConflicts.records.map(row => row.id), ['a'], 'conflicting detail lines never appear in list results');
  const listedInvoices = await listRecords(db, 'w', { collection: 'invoices', count: true }, 'live-assistant', 'world-a');
  assert.deepEqual(listedInvoices.records.map(row => row.id), ['invoiceGood'], 'an untagged detail item is not rescued by a tagged header');
  const searchedConflicts = await searchRecords(db, 'w', { text: 'Conflict Sale', collections: ['transactions'] }, 'live-assistant', 'world-a');
  assert.deepEqual(searchedConflicts.matches, [], 'conflicting detail records never appear in search results');
  const searchedTaggedHeader = await searchRecords(db, 'w', { text: 'INV-TAGGED-HEADER', collections: ['invoices'] }, 'live-assistant', 'world-a');
  assert.deepEqual(searchedTaggedHeader.matches, [], 'an untagged item under a tagged header never appears in search results');
  await assert.rejects(() => listRecords(db, 'w', { collection: 'transactions', cursor: 'abc' }, 'live-assistant', 'world-a'), /Pagination is unavailable/);
});

test('assistant cache entries are isolated by the captured world boundary', async () => {
  const { ReadCache, memoryToolCache } = await import('../server/services/assistantReadCache');
  const scope = { workspaceId: 'w', sandboxId: 's', client: 'http', principalId: 'u', effectivePolicy: 'sandbox:bookkeeper:bookkeeper', sourceScope: 'books' };
  const a = ReadCache.key({ ...scope, worldScope: 'world-a' }, 'v', 'search_records', { text: 'x' }, 'd');
  const b = ReadCache.key({ ...scope, worldScope: 'world-b' }, 'v', 'search_records', { text: 'x' }, 'd');
  const unscoped = ReadCache.key(scope, 'v', 'search_records', { text: 'x' }, 'd');
  assert.notEqual(a, b);
  assert.notEqual(a, unscoped);
  const shared = new ReadCache();
  const cacheA = memoryToolCache({ ...scope, worldScope: 'world-a' }, shared);
  const cacheB = memoryToolCache({ ...scope, worldScope: 'world-b' }, shared);
  const first = await cacheA.read('search_records', { text: 'x' }, async () => ({ value: 'world-A result' }));
  assert.equal(first.hit, false);
  const second = await cacheB.read('search_records', { text: 'x' }, async () => ({ value: 'world-B result' }));
  assert.equal(second.hit, false, 'a world-B turn never hits a world-A cache entry');
  assert.equal(second.value, 'world-B result');
  const fixtureA = ReadCache.key({ ...scope, worldScope: 'world-a' }, 'fixture', 'search_records', { text: 'x' }, 'fixture');
  assert.equal(shared.get(fixtureA, { ...scope, worldScope: 'world-b' }), undefined);
  assert.deepEqual(shared.get(fixtureA, { ...scope, worldScope: 'world-a' }), { value: 'world-A result' });
});

test('world-scoped assistant refuses broad reports but keeps arithmetic available', async () => {
  const books = {} as Firestore;
  const sandbox = { books, workspaceId: 'w', sandboxId: 's', user: { uid: 'u' }, workspace: { assistantWorldScope: 'world-a' } };
  const live = { collection: () => ({ doc: () => ({ get: async () => ({ data: () => ({ uid: 'u', ...sandbox.workspace }) }) }) }) } as unknown as Firestore;
  let cacheLookups = 0;
  const cache = { read: async (_tool: string, _input: unknown, compute: () => Promise<{ value: unknown }>) => { cacheLookups++; return { value: (await compute()).value, hit: false }; } } as never;
  await assert.rejects(runReadTool(live, {} as never, {} as never, sandbox, 'run_report', {}, cache, 'live-assistant'), /cannot guarantee a world-only result/);
  assert.equal(cacheLookups, 0, 'scope refusal precedes cache lookup');
  const result = await runReadTool(live, {} as never, {} as never, sandbox, 'calculate', { expression: '12 + 5' }, cache, 'live-assistant');
  assert.deepEqual(result.body, { expression: '12 + 5', cents: 1700, amount: 17 });
});

test('live pagination never encodes a nested value as a cursor', async () => {
  const query = {
    where: () => query,
    orderBy: () => query,
    limit: () => query,
    get: async () => ({ docs: [
      { id: 'a', data: () => ({ workspaceId: 'w', name: { bankAccount: 'private' } }) },
      { id: 'b', data: () => ({ workspaceId: 'w', name: 'B' }) },
    ] }),
  };
  const db = { collection: () => query } as unknown as Firestore;
  await assert.rejects(listRecords(db, 'w', { collection: 'vendors', orderBy: { field: 'name' }, limit: 1 }, 'live-assistant'), /non-scalar/);
  await assert.rejects(listRecords(db, 'w', { collection: 'employees' }, 'live-assistant'), /Employee records are not available/);
  await assert.rejects(listRecords(db, 'w', { collection: 'vendors', fields: ['bankDetails'] }, 'live-assistant'), /field is not (available|readable)/);
});

// #1029: the writer/sandbox read tools return whole documents, so the same bank/salary/tax keys must be
// gone there too — at any depth, in any letter case, and in the key spellings an export can carry.
test('#1029 the sandbox read path strips employee pay, direct-deposit and vendor banking/tax keys at any depth', () => {
  const result = redact({
    name: 'Acme', amountCents: 1000,
    employee: { salaryCents: 500000, hourlyRateCents: 2500, preTaxDeductionsCents: 10000, bankAccountNumber: '0123456', routingNumber: '021000021', iban: 'IL000000', swift: 'BOFAUS3N', nationalId: '123' },
    vendor: { contactTaxId: 'tax-1', taxNumber: 'T-9', vatNumber: 'V-1', EIN: '12-3456', BANK_ROUTING: 'r', bankDetails: { accountNumber: 'secret', sortCode: '00-00-00' } },
    nested: { deeper: { bankAccount: 'x', note: 'keep me' } },
    apiToken: 'never', passwordHash: 'never',
  });
  const text = JSON.stringify(result);
  for (const secret of ['500000', '2500', '10000', '0123456', '021000021', 'IL000000', 'BOFAUS3N', 'tax-1', 'T-9', 'V-1', '12-3456', 'secret', '00-00-00', 'never']) {
    assert.ok(!text.includes(`"${secret}"`), `the sandbox read result still carries ${secret}: ${text}`);
  }
  assert.match(text, /"amountCents":1000/, 'ordinary amounts are still readable');
  assert.match(text, /"note":"keep me"/, 'a free-text note is not treated as a classified field');
});

// #1319 Phase 4 (#1029): identity and withholding keys are stripped too, and the test now looks for every value.
test('#1029 the sandbox read path strips national identity and withholding facts', () => {
  const result = redact({
    name: 'Dana', status: 'Active',
    nationalId: 'NID-123', SSN: '078-05-1120', social_security_number: 'SSN-2', passportNumber: 'P-77', dateOfBirth: '1990-01-02', dob: '1990-01-03',
    filingStatus: 'Married', allowances: 3, localTaxCode: 'NYC', bankDetails: { accountHolderName: 'Dana D', sortCode: '12-34-56' },
  });
  const text = JSON.stringify(result);
  for (const secret of ['NID-123', '078-05-1120', 'SSN-2', 'P-77', '1990-01-02', '1990-01-03', 'Married', 'NYC', 'Dana D', '12-34-56']) {
    assert.ok(!text.includes(`"${secret}"`), `the sandbox read result still carries ${secret}: ${text}`);
  }
  assert.ok(!/"allowances"/.test(text), 'allowances is gone');
  assert.deepEqual(result, { name: 'Dana', status: 'Active' });
});

// #1029: before this, `where salaryCents > n` + `count: true` read a hidden salary back one comparison at a time,
// because only credential-like names were refused as filter, sort or selected fields.
test('#1029 a hidden field cannot be filtered, sorted or selected (no comparison oracle)', async () => {
  const calls: string[] = [];
  const query = {
    where: (field: string) => { calls.push(field); return query; },
    orderBy: () => query, limit: () => query, startAfter: () => query,
    count: () => ({ get: async () => ({ data: () => ({ count: 1 }) }) }),
    get: async () => ({ docs: [] }),
  };
  const db = { collection: () => query } as unknown as Firestore;
  const attempts: Array<Record<string, unknown>> = [
    { collection: 'employees', where: [{ field: 'salaryCents', op: '>', value: 100000 }], count: true },
    { collection: 'employees', where: [{ field: 'filingStatus', op: '==', value: 'Married' }] },
    { collection: 'employees', orderBy: { field: 'hourlyRateCents' } },
    { collection: 'employees', fields: ['bankAccount'] },
    { collection: 'vendors', where: [{ field: 'bankDetails.iban', op: '>=', value: 'IL' }] },
    { collection: 'vendors', where: [{ field: 'contacts.tax_id', op: '==', value: 'x' }] },
    { collection: 'customers', orderBy: { field: 'TAX_ID' } },
  ];
  for (const attempt of attempts) {
    await assert.rejects(listRecords(db, 'w', attempt), /not readable/, JSON.stringify(attempt));
  }
  assert.deepEqual(calls, [], 'no refused filter ever reached the database');
  // ordinary filters still work
  await listRecords(db, 'w', { collection: 'employees', where: [{ field: 'status', op: '==', value: 'Active' }], count: true });
  assert.deepEqual(calls, ['workspaceId', 'status']);
});

// The field-classification gate lives in assistant-field-policy.test.ts (TypeScript checker, runtime policies).

// #1029 review: credential names are compared with separators removed, like the other sensitive keys.
test('#1029 credential keys are hidden in any spelling', () => {
  for (const key of ['apiKey', 'api_key', 'API-KEY', 'accessCode', 'access_code', 'pass_code', 'refresh_token', 'Password', 'sign_link', 'portal_url']) {
    assert.equal(isSensitiveKey(key), true, key);
  }
  for (const key of ['name', 'amountCents', 'status', 'description', 'balanceCents']) assert.equal(isSensitiveKey(key), false, key);
  const result = redact({ name: 'x', api_key: 'K1', nested: { access_code: 'C1', 'pass-code': 'P1' } });
  assert.deepEqual(result, { name: 'x', nested: {} });
});

test('a scoped draft retry withholds an older unscoped stored reply and creates no second draft', async () => {
  const { assistantTurnHandler } = await import('../server/services/assistantTurnHandler');
  const { turnRequestHash } = await import('../server/services/assistantTurnExecution');
  const question = 'Show the old answer';
  const turnId = '11111111-1111-4111-8111-111111111111';
  const sandboxId = 's1';
  const hash = turnRequestHash(question);
  const client = {
    query: async (sql: string) => {
      if (sql === 'begin' || sql === 'commit' || sql === 'rollback') return { rows: [], rowCount: 0 };
      if (sql.includes('from sandbox.sandboxes')) return { rows: [{ id: sandboxId }], rowCount: 1 };
      if (sql.includes('from assistant."turnExecutions"')) {
        return { rows: [{ sandbox_id: sandboxId, scope: 'sandbox', request_hash: hash, state: 'completed', response_status: 200,
          reply: { status: 'success', answer: 'OLD SCOPED ANSWER', links: [{ collection: 'invoices', id: 'secret' }] }, fresh: true }], rowCount: 1 };
      }
      throw new Error(`unexpected query: ${sql}`);
    },
    release: () => undefined,
  };
  const live = { pool: { connect: async () => client } } as unknown as Firestore;
  let drafted = 0;
  let modelCalls = 0;
  const response: { status: number; body?: Record<string, unknown> } = { status: 0 };
  const res = {
    set: () => res,
    status: (status: number) => { response.status = status; return res; },
    json: (body: Record<string, unknown>) => { response.body = body; return res; },
  };
  const handler = assistantTurnHandler(live, {
    readableSandbox: async () => ({ workspaceId: 'w', sandboxId, user: { uid: 'u' }, workspace: { assistantWorldScope: 'world-a' } }),
    runReadTool: async () => { throw new Error('no read should run'); },
    draftStep: async () => { drafted++; throw new Error('no draft should run'); },
    draftBatch: async () => { drafted++; throw new Error('no draft should run'); },
  } as never, { modelClient: () => ({ models: { generateContent: async () => { modelCalls++; return { text: 'new answer' }; } } }) });
  await handler({ body: { question, turnId } } as never, res as never);
  assert.equal(response.status, 403);
  assert.equal(response.body?.code, 'ASSISTANT_WORLD_SCOPE');
  assert.equal('answer' in (response.body ?? {}), false, 'the older answer and its links are not returned under the new scope');
  assert.equal(drafted, 0, 'the completed turn ID still does not allow another draft');
  assert.equal(modelCalls, 0, 'the model is not called for a suppressed replay');
});
