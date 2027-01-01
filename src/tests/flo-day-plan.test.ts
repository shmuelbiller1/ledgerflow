import test from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from '../server/db/firestore';
import { planMyDay } from '../server/services/floDayPlan';
import { recordLinksFromTool } from '../lib/assistantRecordLinks';

type Where = [string, string, unknown];
const reads: Array<{ name: string; filters: Where[] }> = [];
function books(data: Record<string, Array<Record<string, unknown>>>): Firestore {
  const match = (r: Record<string, unknown>, [f, op, v]: Where) => {
    const x = r[f];
    if (op === '==') return x === v;
    // like the database: a range filter only matches a stored string
    if (typeof x !== 'string') return false;
    return op === '<' ? x < String(v) : op === '<=' ? x <= String(v) : false;
  };
  const query = (name: string, filters: Where[]) => ({
    where: (f: string, op: string, v: unknown) => query(name, [...filters, [f, op, v]]),
    get: async () => {
      reads.push({ name, filters });
      return { docs: (data[name] ?? []).filter(r => filters.every(w => match(r, w))).map(r => ({ id: String(r.id), data: () => r })) };
    },
  });
  return { collection: (name: string) => query(name, []) } as unknown as Firestore;
}

test('Flo day plan (#1067): overdue invoices, bills due this week, drafts and unmatched bank lines, oldest first', async () => {
  const plan = await planMyDay(books({
    invoices: [
      { id: 'i1', workspaceId: 'w', number: 'INV-1', customerName: 'Acme', status: 'sent', dueDate: '2026-11-01', amountCents: 50000, amountPaidCents: 10000 },
      { id: 'i2', workspaceId: 'w', number: 'INV-2', customerName: 'Beta', status: 'sent', dueDate: '2026-10-15', amountCents: 20000 },
      { id: 'i3', workspaceId: 'w', number: 'INV-3', status: 'sent', dueDate: '2026-11-01', amountCents: 9000, amountPaidCents: 9000 },
      { id: 'i4', workspaceId: 'w', number: 'INV-4', status: 'void', dueDate: '2026-11-01', amountCents: 9000 },
      { id: 'i5', workspaceId: 'w', number: 'INV-5', status: 'draft', date: '2026-11-28', amountCents: 7000 },
      { id: 'i7', workspaceId: 'w', number: 'INV-7', status: 'cancelled', dueDate: '2026-11-01', amountCents: 8000 },
      { id: 'i6', workspaceId: 'w', number: 'INV-6', status: 'sent', dueDate: '2026-12-30', amountCents: 7000 },
      { id: 'x1', workspaceId: 'other', number: 'NOT-MINE', status: 'sent', dueDate: '2026-01-01', amountCents: 999999 },
    ],
    bills: [
      { id: 'b1', workspaceId: 'w', vendorName: 'Power Co', status: 'open', dueDate: '2026-12-03', amountCents: 12000 },
      { id: 'b2', workspaceId: 'w', vendorName: 'Rent', status: 'open', dueDate: '2026-12-20', amountCents: 100000 },
    ],
    bankLines: [
      { id: 'l1', workspaceId: 'w', description: 'CARD 1234', date: '2026-11-27', amountCents: -4500 },
      { id: 'l2', workspaceId: 'w', description: 'DEPOSIT', date: '2026-11-26', amountCents: 20000, status: 'matched' },
    ],
  }), 'w', '2026-11-29', 'USD');

  assert.equal(plan.today, '2026-11-29');
  assert.deepEqual(plan.overdueInvoices.oldest.map(i => [i.number, i.amountCents]), [['INV-2', 20000], ['INV-1', 40000]]);
  assert.deepEqual(plan.overdueInvoices.totalsByCurrency, { USD: 60000 });
  assert.deepEqual(plan.billsDueSoon.next.map(b => b.name), ['Power Co'], 'only bills due within 7 days');
  assert.deepEqual(plan.draftInvoices.items.map(i => i.number), ['INV-5']);
  assert.deepEqual(plan.unmatchedBankLines!.items.map(l => [l.name, l.amountCents]), [['CARD 1234', -4500]]);
  assert.ok(!JSON.stringify(plan).includes('NOT-MINE'), 'another workspace never shows');
  assert.deepEqual(recordLinksFromTool('plan_my_day', plan).map(link => link.id), ['i2', 'i1', 'i5', 'b1']);
  assert.ok(!recordLinksFromTool('plan_my_day', plan).some(link => link.id === 'l1'));

});

test('day plan refuses an absent home currency rather than attributing amounts to USD', async () => {
  await assert.rejects(planMyDay(books({}), 'w', '2026-11-29', ''), /workspace currency/i);
});

test('day plan totals stay per currency and each item carries its currency (Codex #1075)', async () => {
  const plan = await planMyDay(books({ invoices: [
    { id: 'u', workspaceId: 'w', status: 'sent', dueDate: '2026-11-01', amountCents: 10000, currency: 'USD' },
    { id: 'e', workspaceId: 'w', status: 'sent', dueDate: '2026-11-02', amountCents: 10000, currency: 'eur' },
    { id: 'p', workspaceId: 'w', status: 'paid', dueDate: '2026-11-02', amountCents: 7000 },
    { id: 'r', workspaceId: 'w', status: 'rejected', dueDate: '2026-11-02', amountCents: 5000 },
  ] }), 'w', '2026-11-29', 'USD');
  assert.deepEqual(plan.overdueInvoices.totalsByCurrency, { USD: 10000, EUR: 10000 });
  assert.deepEqual(plan.overdueInvoices.oldest.map(i => i.currency), ['USD', 'EUR']);
});

test('a day plan with bank lines disabled omits them (used for viewers)', async () => {
  const plan = await planMyDay(books({ bankLines: [{ id: 'l', workspaceId: 'w', description: 'CARD', amountCents: -1 }] }), 'w', '2026-11-29', 'USD', { bankLines: false });
  assert.equal(plan.unmatchedBankLines, undefined);
});

test('the day plan is offered only for questions about the day, so other questions keep their tools (#1067)', async () => {
  const { readToolsFor } = await import('../server/services/assistantCatalog');
  const names = (q: string) => readToolsFor(q).map(t => t.name);
  assert.ok(names('What should I do today?').includes('plan_my_day'));
  assert.ok(!names('Should we record a payment?').includes('plan_my_day'));
});

test('the day plan asks the database only for past-due and draft invoices and bills due this week (audit 29 Nov)', async () => {
  reads.length = 0;
  await planMyDay(books({}), 'w', '2026-11-29', 'USD', { bankLines: false });
  const filters = (name: string) => reads.filter(r => r.name === name).map(r => r.filters.filter(([f]) => f !== 'workspaceId'));
  assert.deepEqual(filters('invoices'), [[['dueDate', '<', '2026-11-29']], [['status', '==', 'draft']]]);
  assert.deepEqual(filters('bills'), [[['dueDate', '<=', '2026-12-06']]]);
  assert.ok(reads.every(r => r.filters.some(([f, , v]) => f === 'workspaceId' && v === 'w')), 'every read stays in the workspace');
});

test('assistant day-plan routing only exposes bank lines to established ledger-writer roles', async () => {
  const { runReadTool } = await import('../server/routes/sandboxRoutes');
  const workspace = { uid: 'owner', members: ['owner', 'viewer', 'accountant', 'bookkeeper', 'unknown', 'malformed', 'unlisted'], roles: { viewer: 'viewer', accountant: 'accountant', bookkeeper: 'bookkeeper', unknown: 'unrecognized', malformed: 17 }, currency: 'USD', timezone: 'UTC' };
  const db = books({ bankLines: [
    { id: 'ours', workspaceId: 'w', description: 'Our line', amountCents: -100 },
    { id: 'foreign', workspaceId: 'other', description: 'Other line', amountCents: -200 },
  ] });
  const live = { collection: (name: string) => name === 'workspaces'
    ? { doc: () => ({ get: async () => ({ data: () => workspace }) }) }
    : db.collection(name) } as unknown as Firestore;
  const cache = { read: async (_tool: string, _args: Record<string, unknown>, run: () => Promise<{ value: unknown }>) => ({ value: (await run()).value, hit: false }) };
  const run = async (uid: string) => {
    reads.length = 0;
    const result = await runReadTool(live, {} as never, {} as never, { books: db, workspaceId: 'w', sandboxId: '', user: { uid }, workspace }, 'plan_my_day', {}, cache, 'live-assistant');
    return result.body as { unmatchedBankLines?: { items: Array<{ id: string }> } };
  };
  for (const uid of ['viewer', 'unknown', 'malformed', 'unlisted']) {
    const result = await run(uid);
    assert.equal(result.unmatchedBankLines, undefined, uid);
    assert.ok(!reads.some(read => read.name === 'bankLines'), uid);
  }
  for (const uid of ['owner', 'accountant', 'bookkeeper']) {
    const result = await run(uid);
    assert.deepEqual(result.unmatchedBankLines?.items.map(item => item.id), ['ours'], uid);
    assert.ok(reads.some(read => read.name === 'bankLines'), uid);
  }
});

test('HTTP live assistant checks membership and filters day-plan bank lines before the provider sees them', async t => {
  const { default: express } = await import('express');
  const { createSandboxPersonRouter } = await import('../server/routes/sandboxRoutes');
  const workspace: Record<string, unknown> = { uid: 'owner', members: ['owner', 'viewer', 'unknown'], roles: { viewer: 'viewer', unknown: 'unrecognized' }, currency: 'USD', bypassBilling: true };
  const book = books({ bankLines: [{ id: 'bank1', workspaceId: 'w', description: 'PRIVATE LINE', amountCents: -123 }] });
  const query = async () => ({ rows: [] });
  const db = {
    pool: { query, connect: async () => ({ query, release: () => {} }) },
    tableSource: (table: string) => `"${table}"`,
    collection: (name: string) => name === 'workspaces' ? { doc: (id: string) => ({ get: async () => ({ exists: id === 'w', data: () => id === 'w' ? workspace : undefined }) }) }
      : name === 'billingLedgerTraces' ? { doc: () => ({ set: async () => {} }) }
        : name === 'users' ? { doc: () => ({ get: async () => ({ exists: false, data: () => undefined }) }) } : book.collection(name),
  } as unknown as Firestore;
  let calls: Array<Record<string, unknown>> = [];
  const app = express(); app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/sandboxes', (req, _res, next) => {
    Object.assign(req, { user: { uid: req.header('x-test-uid'), aal: 'aal2' } }); next();
  }, createSandboxPersonRouter(db, { turnRateLimit: (_req, _res, next) => next(), modelClient: () => ({ models: { generateContent: async request => {
    calls.push(request);
    return calls.length === 1 ? { functionCalls: [{ name: 'plan_my_day', args: {} }] } : { text: 'Your day is ready.' };
  } } }) }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const { port } = server.address() as import('node:net').AddressInfo;
  const send = async (uid: string) => {
    calls = [];
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/workspaces/w/sandboxes/assistant/turn`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-test-uid': uid }, body: JSON.stringify({ question: 'What should I do today?' }),
    });
    const body = await res.json() as Record<string, unknown>;
    return { status: res.status, body, providerInput: JSON.stringify(calls[1]?.contents ?? []) };
  };
  for (const uid of ['viewer', 'unknown']) {
    const result = await send(uid);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.doesNotMatch(result.providerInput, /PRIVATE LINE|bank1/);
  }
  const owner = await send('owner');
  assert.equal(owner.status, 200, JSON.stringify(owner.body));
  assert.match(owner.providerInput, /PRIVATE LINE/);
  const outsider = await send('outsider');
  assert.equal(outsider.status, 403);
  assert.equal(calls.length, 0, 'non-member never reaches a provider');
});
