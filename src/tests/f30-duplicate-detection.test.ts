/**
 * AI #3 / duplicate detection, items 1, 2 and 3.
 *
 * Covered here:
 * - a repeated invoice number inside one workspace is a warning between live invoices, with the existing invoice named, and still saves;
 * - a repeated bill (same vendor, number, amount and date) is a warning naming the existing bill, and still saves;
 * - legitimate repeats stay allowed, and a record being edited does not clash with itself;
 * - an identical journal entry gets a warning naming the existing entry, and still saves.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AnyCommandDefinition } from '../server/commands/types';
import { invoiceCreateCommand, invoiceUpdateCommand, billCreateCommand, billUpdateCommand } from '../server/commands/documents';
import { documentPostCommand } from '../server/commands/documentPost';
import { journalCreateCommand } from '../server/commands/ledger';
import { findDuplicate } from '../areas/accounting/server/duplicateDetector';
import { commandHarness, MemoryDb } from './helpers/commandTestUtils';
import { TEST_CURRENCY } from './helpers/testCurrency';

const OWNER = 'owner-1';
const WS = 'ws-f30';
const id = (name: string) => `${WS}_${name}`;
const COMMANDS: AnyCommandDefinition[] = [
  invoiceCreateCommand, invoiceUpdateCommand, billCreateCommand, billUpdateCommand, documentPostCommand, journalCreateCommand,
];

function seed(db: MemoryDb): void {
  db.seed(`workspaces/${WS}`, {
    uid: OWNER, name: 'Duplicate Lane Co', currency: TEST_CURRENCY, members: [OWNER], roles: { [OWNER]: 'owner' },
    defaultAccountMappings: { ar: id('ar'), ap: id('ap'), revenue: id('sales'), tax: id('tax') },
  });
  for (const account of [
    { id: id('bank'), name: 'Harbor Bank', type: 'asset', category: 'Cash', code: '1010' },
    { id: id('ar'), name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' },
    { id: id('ap'), name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' },
    { id: id('tax'), name: 'Sales Tax Payable', type: 'liability', category: 'Taxes', code: '2200' },
    { id: id('sales'), name: 'Service Revenue', type: 'income', category: 'Revenue', code: '4000' },
    { id: id('expense'), name: 'Office Supplies', type: 'expense', category: 'Expenses', code: '6000' },
  ]) db.seed(`chartAccounts/${account.id}`, { workspaceId: WS, uid: OWNER, balanceCents: 0, ...account });
  db.seed(`customers/${id('c1')}`, { workspaceId: WS, uid: OWNER, name: 'Acme', status: 'active' });
  db.seed(`customers/${id('c2')}`, { workspaceId: WS, uid: OWNER, name: 'Bright Side', status: 'active' });
  db.seed(`vendors/${id('v1')}`, { workspaceId: WS, uid: OWNER, name: 'Paper Co', status: 'active' });
  db.seed(`vendors/${id('v2')}`, { workspaceId: WS, uid: OWNER, name: 'Ink Ltd', status: 'active' });
}

const harness = () => commandHarness({ commands: COMMANDS, workspaceId: WS, seed });

const invoice = (extra: Record<string, unknown> = {}) => ({
  customerId: id('c1'), number: 'INV-1', date: '2026-04-10', dueDate: '2026-05-10',
  amountCents: 10000, currency: TEST_CURRENCY, status: 'draft',
  lines: [{ description: 'Work', quantity: 1, unitPriceCents: 10000, amountCents: 10000, accountId: id('sales') }],
  ...extra,
});

const bill = (extra: Record<string, unknown> = {}) => ({
  vendorId: id('v1'), vendorName: 'Paper Co', number: 'BILL-1', date: '2026-04-10', dueDate: '2026-05-10',
  status: 'pending', amountCents: 12000, taxAmountCents: 0, currency: TEST_CURRENCY,
  splits: [{ description: 'Supplies', amountCents: 12000, accountId: id('expense') }],
  ...extra,
});

const jsonOf = async <T>(answer: Response): Promise<T> => await answer.json() as T;

describe('AI #3 duplicate detection (items 1, 2 and 3)', () => {
  test('1. the same invoice number twice is a warning, names the existing invoice, and both save', async () => {
    const h = await harness();
    const first = await h.run(OWNER, 'invoice.create', { invoice: invoice() });
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    const firstBody = await jsonOf<{ data?: { documentId?: string } }>(first);

    const again = await h.run(OWNER, 'invoice.create', { invoice: invoice({ date: '2026-04-11', customerId: id('c2') }) });
    assert.equal(again.status, 200, JSON.stringify(await again.clone().json()));
    const saved = await jsonOf<{ data?: { warnings?: string[]; body?: { warnings?: string[] }; numberRepeated?: { number?: string; documentId?: string } } }>(again);
    const warnings = saved.data?.warnings || [];
    const warning = warnings.find(text => text.includes(String(firstBody.data?.documentId))) || '';
    assert.ok(warning, 'the warning names the existing invoice');
    assert.match(warning, /Check that this is not a duplicate/);
    assert.doesNotMatch(warning, /cannot have the same number/, 'the warning does not say the save is forbidden');
    assert.equal(saved.data?.numberRepeated?.number, 'INV-1');
    assert.equal(saved.data?.numberRepeated?.documentId, firstBody.data?.documentId);
    assert.equal(h.db.entries('invoices').length, 2, 'the repeated number still saves as a warning');

    // case and spacing differences still warn and save
    const variant = await h.run(OWNER, 'invoice.create', { invoice: invoice({ number: '  inv-1  ', date: '2026-04-12' }) });
    assert.equal(variant.status, 200, JSON.stringify(await variant.clone().json()));
    assert.equal(h.db.entries('invoices').length, 3);
  });

  test('1. the same invoice number through the post route warns too', async () => {
    const h = await harness();
    const first = await h.run(OWNER, 'invoice.create', { invoice: invoice() });
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    const firstBody = await jsonOf<{ data?: { documentId?: string } }>(first);

    const again = await h.run(OWNER, 'document.post', {
      collection: 'invoices', action: 'create', docId: id('posted-duplicate'),
      data: invoice({ date: '2026-04-11', customerId: id('c2') }),
    });
    assert.equal(again.status, 200, JSON.stringify(await again.clone().json()));
    const saved = await jsonOf<{ data?: { warnings?: string[]; body?: { warnings?: string[] } } }>(again);
    const warnings = saved.data?.warnings || saved.data?.body?.warnings || [];
    assert.ok(warnings.some(warning => warning.includes(String(firstBody.data?.documentId))));
    assert.equal(h.db.entries('invoices').length, 2);
  });

  test('1. an invoice does not clash with itself, a different number, or a void invoice', async () => {
    const h = await harness();
    const first = await h.run(OWNER, 'invoice.create', { invoice: invoice() });
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    const firstId = String((await jsonOf<{ data?: { documentId?: string } }>(first)).data?.documentId);

    // saving the same invoice again keeps its own number
    const kept = await h.run(OWNER, 'invoice.update', { id: firstId, data: { notes: 'checked' } });
    assert.equal(kept.status, 200, JSON.stringify(await kept.clone().json()));

    // a different number is allowed for the same customer
    const different = await h.run(OWNER, 'invoice.create', { invoice: invoice({ id: id('inv-2'), number: 'INV-2' }) });
    assert.equal(different.status, 200, JSON.stringify(await different.clone().json()));

    // a void invoice frees its number
    const voided = await h.run(OWNER, 'invoice.update', { id: firstId, data: { status: 'void' } });
    assert.equal(voided.status, 200, JSON.stringify(await voided.clone().json()));
    const reused = await h.run(OWNER, 'invoice.create', { invoice: invoice({ id: id('inv-3'), number: 'INV-1', customerId: id('c2') }) });
    assert.equal(reused.status, 200, JSON.stringify(await reused.clone().json()));
    assert.equal(h.db.entries('invoices').length, 3);
  });

  test('2. the same vendor bill gets a warning that names the existing bill, and still saves', async () => {
    const h = await harness();
    const first = await h.run(OWNER, 'bill.create', { bill: bill() });
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    const firstBody = await jsonOf<{ data?: { documentId?: string } }>(first);

    const again = await h.run(OWNER, 'bill.create', { bill: bill({ id: id('bill-second') }) });
    assert.equal(again.status, 200, JSON.stringify(await again.clone().json()));
    const saved = await jsonOf<{ data?: { warnings?: string[]; body?: { warnings?: string[] } } }>(again);
    const warnings = saved.data?.warnings || [];
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /This bill matches existing bill/);
    assert.ok(warnings[0].includes(String(firstBody.data?.documentId)), 'the warning names the existing bill');
    assert.match(warnings[0], /number "BILL-1"/);
    assert.deepEqual(saved.data?.body?.warnings, warnings, 'the transport reads body.warnings for the toast');
    assert.equal(h.db.entries('bills').length, 2, 'the repeated bill still saved');
  });

  test('2. the same vendor bill through the post route warns too', async () => {
    const h = await harness();
    const first = await h.run(OWNER, 'bill.create', { bill: bill() });
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    const firstId = String((await jsonOf<{ data?: { documentId?: string } }>(first)).data?.documentId);

    const again = await h.run(OWNER, 'document.post', {
      collection: 'bills', action: 'create', docId: id('bill-posted-duplicate'), data: bill(),
    });
    assert.equal(again.status, 200, JSON.stringify(await again.clone().json()));
    const saved = await jsonOf<{ data?: { warnings?: string[]; body?: { warnings?: string[] } } }>(again);
    assert.ok((saved.data?.warnings || [])[0]?.includes(firstId));
    assert.ok((saved.data?.body?.warnings || [])[0]?.includes(firstId));
    assert.equal(h.db.entries('bills').length, 2);
  });

  test('1. a retired invoice or a retired candidate is not a duplicate, so voiding a duplicate saves', async () => {
    const h = await harness();
    const first = await h.run(OWNER, 'invoice.create', { invoice: invoice() });
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    const firstId = String((await jsonOf<{ data?: { documentId?: string } }>(first)).data?.documentId);
    // A second live duplicate from before this guard existed: the owner must be able to void one.
    h.db.seed(`invoices/${id('old-dup')}`, {
      workspaceId: WS, customerId: id('c1'), number: 'INV-1', date: '2026-04-09', dueDate: '2026-05-09',
      amountCents: 10000, currency: TEST_CURRENCY, status: 'sent',
    });
    const voided = await h.run(OWNER, 'invoice.update', { id: firstId, data: { status: 'void' } });
    assert.equal(voided.status, 200, JSON.stringify(await voided.clone().json()));
    // The other live duplicate still warns about a new live invoice.
    const again = await h.run(OWNER, 'invoice.create', { invoice: invoice({ id: id('inv-live-again') }) });
    assert.equal(again.status, 200, JSON.stringify(await again.clone().json()));
    const againSaved = await jsonOf<{ data?: { warnings?: string[] } }>(again);
    assert.ok((againSaved.data?.warnings || []).some(warning => warning.includes(id('old-dup'))));
    // A retired candidate does not refuse a new live invoice, and vice versa.
    h.db.seed(`invoices/${id('retired-dup')}`, { workspaceId: WS, customerId: id('c1'), number: 'INV-OLD', status: 'void', amountCents: 5000 });
    const reused = await h.run(OWNER, 'invoice.create', { invoice: invoice({ id: id('inv-reused'), number: 'INV-OLD' }) });
    assert.equal(reused.status, 200, JSON.stringify(await reused.clone().json()));
  });

  test('2. bill duplicate detection uses the effective date, home currency and issue date', async () => {
    const h = await harness();
    // A stored bill with no currency is in the workspace home currency.
    h.db.seed(`bills/${id('bill-no-currency')}`, {
      workspaceId: WS, vendorId: id('v1'), vendorName: 'Paper Co', number: 'BILL-NC', date: '2026-04-10',
      amountCents: 12000, status: 'pending',
    });
    const withHomeCurrency = await h.run(OWNER, 'bill.create', { bill: bill({ id: id('bill-home'), number: 'BILL-NC' }) });
    assert.equal(withHomeCurrency.status, 200, JSON.stringify(await withHomeCurrency.clone().json()));
    const homeBody = await jsonOf<{ data?: { warnings?: string[] } }>(withHomeCurrency);
    assert.ok((homeBody.data?.warnings || [])[0]?.includes(id('bill-no-currency')), 'missing currency fills from the workspace home');

    // Two undated identical bills post on postingToday: still one repeated-bill warning.
    const undated = (billId: string) => bill({ id: billId, number: 'BILL-UNDATED', date: undefined });
    const firstUndated = await h.run(OWNER, 'bill.create', { bill: undated(id('bill-undated-1')) });
    assert.equal(firstUndated.status, 200, JSON.stringify(await firstUndated.clone().json()));
    const secondUndated = await h.run(OWNER, 'bill.create', { bill: undated(id('bill-undated-2')) });
    assert.equal(secondUndated.status, 200, JSON.stringify(await secondUndated.clone().json()));
    const undatedWarnings = (await jsonOf<{ data?: { warnings?: string[] } }>(secondUndated)).data?.warnings || [];
    assert.ok(undatedWarnings[0]?.includes(id('bill-undated-1')), 'two undated identical bills still match');

    // Same effective date but a different issue date is not the same bill.
    const differentIssue = await h.run(OWNER, 'bill.create', { bill: bill({ id: id('bill-issue'), number: 'BILL-ISSUE', issueDate: '2026-04-09' }) });
    assert.equal(differentIssue.status, 200, JSON.stringify(await differentIssue.clone().json()));
    const sameIssue = await h.run(OWNER, 'bill.create', { bill: bill({ id: id('bill-issue-2'), number: 'BILL-ISSUE', issueDate: '2026-04-10' }) });
    assert.equal(sameIssue.status, 200, JSON.stringify(await sameIssue.clone().json()));
    assert.equal((await jsonOf<{ data?: { warnings?: string[] } }>(sameIssue)).data?.warnings, undefined, 'different issueDate does not match');
  });


  test('1. a rejected invoice can be retired, and a rejected invoice does not block a live one', async () => {
    const h = await harness();
    for (const docId of [id('rejected-a'), id('rejected-b')]) {
      h.db.seed(`invoices/${docId}`, {
        workspaceId: WS, customerId: id('c1'), number: 'INV-REJECTED', date: '2026-04-09', dueDate: '2026-05-09',
        amountCents: 10000, currency: TEST_CURRENCY, status: 'sent', lines: [],
      });
    }
    // Two old live invoices share a number: rejecting each one must be allowed.
    for (const docId of [id('rejected-a'), id('rejected-b')]) {
      const rejected = await h.run(OWNER, 'invoice.update', { id: docId, data: { status: 'rejected' } });
      assert.equal(rejected.status, 200, JSON.stringify(await rejected.clone().json()));
    }

    // A rejected invoice frees the number for a new live invoice.
    const reused = await h.run(OWNER, 'invoice.create', { invoice: invoice({ id: id('live-after-reject'), number: 'INV-REJECTED' }) });
    assert.equal(reused.status, 200, JSON.stringify(await reused.clone().json()));
    const match = await findDuplicate(h.db as never, WS, {
      kind: 'invoice', id: id('candidate'), number: 'INV-REJECTED', status: 'rejected',
    });
    assert.equal(match, null, 'a retired candidate is not compared');
  });

  test('2. bill currency follows the shared book-currency policy and undated bills use the posting day', async () => {
    const h = await harness();
    // Stored bill with no currency is the books' currency, and does not match a different currency.
    h.db.seed(`bills/${id('bill-missing-currency')}`, {
      workspaceId: WS, vendorId: id('v1'), vendorName: 'Paper Co', number: 'BILL-MC', date: '2026-04-10',
      amountCents: 12000, status: 'pending',
    });
    const foreign = await h.run(OWNER, 'bill.create', { bill: bill({ id: id('bill-foreign'), number: 'BILL-MC', currency: 'EUR', exchangeRate: 1.1 }) });
    assert.equal(foreign.status, 200, JSON.stringify(await foreign.clone().json()));
    assert.equal((await jsonOf<{ data?: { warnings?: string[] } }>(foreign)).data?.warnings, undefined, 'missing currency is the home currency, not every currency');

    // A bill saved on an earlier day with no date: on today's posting day it is an undated bill too.
    h.db.seed(`bills/${id('bill-old-undated')}`, {
      workspaceId: WS, vendorId: id('v1'), vendorName: 'Paper Co', number: 'BILL-OLD-UNDATED',
      amountCents: 12000, status: 'pending', duplicateDate: '2026-04-01',
    });
    const undated = await h.run(OWNER, 'bill.create', { bill: bill({ id: id('bill-undated-new'), number: 'BILL-OLD-UNDATED', date: undefined, issueDate: undefined }) });
    assert.equal(undated.status, 200, JSON.stringify(await undated.clone().json()));
    const warnings = (await jsonOf<{ data?: { warnings?: string[] } }>(undated)).data?.warnings || [];
    assert.ok(warnings[0]?.includes(id('bill-old-undated')), 'both undated bills use the same effective posting day');

    // With no workspace currency the shared policy uses the unnamed-books currency for both sides.
    const db = new MemoryDb();
    db.seed(`bills/${id('bill-no-books-currency')}`, {
      workspaceId: WS, vendorId: id('v1'), number: 'BILL-NBC', date: '2026-04-10', amountCents: 12000, status: 'pending',
    });
    const match = await findDuplicate(db as never, WS, {
      kind: 'bill', id: id('new-nbc'), vendorId: id('v1'), vendorName: 'Paper Co', number: 'BILL-NBC',
      amountCents: 12000, date: '2026-04-10', currency: 'USD', homeCurrency: undefined, status: 'pending', today: '2026-04-10',
    });
    assert.equal(match?.id, id('bill-no-books-currency'), 'both sides resolve through bookCurrency');
  });

  test('3. an identical journal entry gets a warning naming the existing entry, and still saves', async () => {
    const h = await harness();
    const entry = (entryId: string, extra: Record<string, unknown> = {}) => ({
      transaction: {
        id: id(entryId), workspaceId: WS, date: '2026-04-10', description: 'Hand entry', reference: 'JE-1',
        currency: TEST_CURRENCY, totalAmountCents: 5000, status: 'completed', type: 'journal',
        lines: [{ accountId: id('expense'), amountCents: 5000 }, { accountId: id('bank'), amountCents: -5000 }],
        ...extra,
      },
    });
    const first = await h.run(OWNER, 'journal.create', entry('journal-1'));
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));

    const second = await h.run(OWNER, 'journal.create', entry('journal-2', { reference: 'JE-2' }));
    assert.equal(second.status, 200, 'the second entry is not blocked');
    const body = await jsonOf<{ data?: { warnings?: string[]; transaction?: { id?: string } } }>(second);
    assert.ok(body.data?.transaction?.id);
    const warning = body.data?.warnings?.[0] || '';
    assert.match(warning, /matches existing entry JE-1/);
    assert.match(warning, /2026-04-10/);
    assert.equal(h.db.entries('transactions').length, 2, 'both entries were saved');

    const differentDate = await h.run(OWNER, 'journal.create', entry('journal-3', { date: '2026-04-11', reference: 'JE-3' }));
    assert.equal(differentDate.status, 200);
    assert.equal((await jsonOf<{ data?: { warnings?: string[] } }>(differentDate)).data?.warnings, undefined);

    const differentLines = await h.run(OWNER, 'journal.create', entry('journal-4', {
      reference: 'JE-4',
      lines: [{ accountId: id('expense'), amountCents: 6000 }, { accountId: id('bank'), amountCents: -6000 }],
    }));
    assert.equal(differentLines.status, 200);
    assert.equal((await jsonOf<{ data?: { warnings?: string[] } }>(differentLines)).data?.warnings, undefined);
  });

  test('2. a bill does not clash with itself, or with a different vendor, number, amount or date', async () => {
    const h = await harness();
    const first = await h.run(OWNER, 'bill.create', { bill: bill() });
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    const firstId = String((await jsonOf<{ data?: { documentId?: string } }>(first)).data?.documentId);

    // saving the same bill again keeps its own match
    const kept = await h.run(OWNER, 'bill.update', { id: firstId, data: { notes: 'checked' } });
    assert.equal(kept.status, 200, JSON.stringify(await kept.clone().json()));

    for (const [label, extra] of [
      ['different number', { number: 'BILL-2' }],
      ['different vendor', { vendorId: id('v2'), vendorName: 'Ink Ltd' }],
      ['different amount', { amountCents: 13000, splits: [{ description: 'Supplies', amountCents: 13000, accountId: id('expense') }] }],
      ['different date', { date: '2026-04-11' }],
    ] as const) {
      const billId = id(`bill-${label.replace(/\s+/g, '-')}`);
      const saved = await h.run(OWNER, 'bill.create', { bill: bill({ id: billId, ...extra }) });
      assert.equal(saved.status, 200, `${label}: ${JSON.stringify(await saved.clone().json())}`);
    }
    assert.equal(h.db.entries('bills').length, 5);

    // a void bill frees the match
    const voided = await h.run(OWNER, 'bill.update', { id: firstId, data: { status: 'void' } });
    assert.equal(voided.status, 200, JSON.stringify(await voided.clone().json()));
    const reused = await h.run(OWNER, 'bill.create', { bill: bill({ id: id('bill-reused') }) });
    assert.equal(reused.status, 200, JSON.stringify(await reused.clone().json()));
    assert.equal(h.db.entries('bills').length, 6);
  });

  test('1. an old book with two live invoices sharing a number still saves unchanged edits, but a changed number clash is refused', async () => {
    const h = await harness();
    for (const docId of [id('old-a'), id('old-b')]) {
      h.db.seed(`invoices/${docId}`, {
        workspaceId: WS, customerId: id('c1'), number: 'INV-OLD', date: '2026-04-09', dueDate: '2026-05-09',
        amountCents: 10000, currency: TEST_CURRENCY, status: 'sent',
        lines: [{ description: 'Work', quantity: 1, unitPriceCents: 10000, amountCents: 10000, accountId: id('sales') }],
      });
    }
    // A whole-invoice edit screen sends number and status back unchanged: it must not lock either old invoice.
    const whole = invoice({ number: 'INV-OLD', status: 'sent', notes: 'checked' });
    const saved = await h.run(OWNER, 'invoice.update', { id: id('old-a'), data: whole });
    assert.equal(saved.status, 200, JSON.stringify(await saved.clone().json()));
    const posted = await h.run(OWNER, 'document.post', {
      collection: 'invoices', action: 'update', docId: id('old-b'), data: whole,
    });
    assert.equal(posted.status, 200, JSON.stringify(await posted.clone().json()));

    const first = await h.run(OWNER, 'invoice.create', { invoice: invoice({ id: id('number-a'), number: 'INV-A' }) });
    assert.equal(first.status, 200, JSON.stringify(await first.clone().json()));
    const second = await h.run(OWNER, 'invoice.create', { invoice: invoice({ id: id('number-b'), number: 'INV-B' }) });
    assert.equal(second.status, 200, JSON.stringify(await second.clone().json()));
    const secondId = String((await jsonOf<{ data?: { documentId?: string } }>(second)).data?.documentId);

    // Changing an existing invoice's number so that it clashes with another live invoice is refused.
    const changed = await h.run(OWNER, 'invoice.update', { id: secondId, data: { number: 'INV-A' } });
    assert.equal(changed.status, 409, JSON.stringify(await changed.clone().json()));
    const refused = await jsonOf<{ code?: string; details?: { duplicateOf?: string } }>(changed);
    assert.equal(refused.code, 'DUPLICATE_RECORD');
    const firstId = String((await jsonOf<{ data?: { documentId?: string } }>(first)).data?.documentId);
    assert.equal(refused.details?.duplicateOf, firstId);
  });
});
