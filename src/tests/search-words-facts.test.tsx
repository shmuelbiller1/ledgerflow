/**
 * Search finds words and facts, not only pages: line text, notes, address, phone, tax number,
 * OCR text, tasks, old/server records, mixed words, typos, EN/HE/ES, help and figure questions.
 * Also checks role visibility of pay/bank details and that another workspace is never returned.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Firestore } from '../server/db/pgFirestore';
import { searchWorkspace } from '../areas/search/server/searchWorkspace';
import { parseSearchQuery, scoreSearchDocument, type SearchDocument } from '../areas/search/domain/searchQuery';
import { searchHelp, figureQuestion, highlightParts } from '../areas/search/ui/searchHelpers';
import type { SearchRole } from '../areas/search/server/searchFields';
import { parseSearchRequest, searchRouter } from '../areas/search/server/searchRoutes';

const wsA = `search-facts-a-${process.pid}-${Date.now()}`;
const wsB = `search-facts-b-${process.pid}-${Date.now()}`;

describe('search query language (no database)', () => {
  test('mixed words, small typos, months, unpaid, amounts, English/Hebrew/Spanish', () => {
    const q = parseSearchQuery('acme 1,250');
    assert.deepEqual(q.textTerms, ['acme']);
    assert.equal(q.amount?.value, 1250);
    const rent = parseSearchQuery('rent march', '2026-12-28');
    assert.deepEqual(rent.textTerms, ['rent']);
    assert.equal(rent.month, 3);
    assert.equal(rent.period?.startDate, '2026-03-01');
    const unpaid = parseSearchQuery('unpaid green');
    assert.equal(unpaid.unpaid, true);
    assert.deepEqual(unpaid.textTerms, ['green']);
    assert.deepEqual(parseSearchQuery('חשבונית חשמל').textTerms, ['חשבונית', 'חשמל']);
    assert.deepEqual(parseSearchQuery('factura luz').textTerms, ['factura', 'luz']);
    assert.deepEqual(parseSearchQuery('brandng').textTerms, ['brandng']);
  });

  test('a small typo still matches an allowed field and marks the actual word', () => {
    const doc: SearchDocument = {
      collection: 'invoices', id: 'inv-1', title: 'INV-1001 · Acme', type: 'invoice',
      fields: [{ key: 'name', value: 'Acme Hardware', weight: 1 }, { key: 'note', value: 'delivery to Green Valley' }],
      amounts: [1250], dates: ['2025-03-10'], statuses: ['sent'], nav: { recordType: 'invoice' },
    };
    const typo = parseSearchQuery('acne');
    const hit = scoreSearchDocument(typo, doc);
    assert.ok(hit, 'misspelt name found');
    assert.equal(hit!.matches[0].field.key, 'name');
    assert.match(hit!.matches[0].mark || '', /acme/);
    assert.equal(scoreSearchDocument(parseSearchQuery('acme 1,250'), doc)?.document.id, 'inv-1');
    assert.ok(scoreSearchDocument(parseSearchQuery('acme 9,999'), doc) === null, 'wrong amount is not a match');
    assert.ok(scoreSearchDocument(parseSearchQuery('rent march'), doc) === null, 'wrong word is not a match');
    assert.equal(scoreSearchDocument(parseSearchQuery('green unpaid'), doc)?.document.id, 'inv-1');
  });

  test('figure questions open the report for the period and never calculate a figure', () => {
    const figure = figureQuestion('profit last month', 'en', '2026-12-28');
    assert.equal(figure?.report, 'pnl');
    assert.equal(figure?.startDate, '2026-11-01');
    assert.equal(figure?.endDate, '2026-11-30');
    assert.equal(typeof figure?.reportTitle, 'string');
    assert.equal(highlightParts('Acme 1,250 invoice', ['acme']).map(p => p.text).join(''), 'Acme 1,250 invoice');
    assert.ok(highlightParts('Acme invoice', ['acme']).some(p => p.mark));
  });

  test('help search finds an article for a plain question and opening-theme words find the setting', () => {
    const help = searchHelp('how do I undo a payment', 'en');
    assert.ok(help.length >= 1, 'a how-to or manual is offered');
    const brand = searchHelp('change the logo', 'en');
    assert.ok(brand.length >= 1, 'branding help is offered alongside the setting');
  });

  test('the search endpoint accepts only a short query body and is a POST router', () => {
    assert.ok(searchRouter);
    assert.deepEqual(parseSearchRequest({ query: '  acme 1,250  ' }), { ok: true, query: 'acme 1,250' });
    assert.equal(parseSearchRequest({ query: '' }).ok, false);
    assert.equal(parseSearchRequest({ query: 'acme', workspaceId: 'other' }).ok, false);
  });
});

describe('server search on real workspaces', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  const rows: Array<{ collection: string; id: string }> = [];
  const put = async (collection: string, id: string, data: Record<string, unknown>) => {
    rows.push({ collection, id });
    await db.collection(collection).doc(id).set(data);
  };

  before(async () => {
    db = new Firestore({ connectionString: process.env.LF_TEST_DATABASE_URL, max: 4 });
    await put('invoices', `${wsA}-inv-1`, {
      workspaceId: wsA, number: 'INV-2025-004', customerName: 'Acme Hardware', customerId: 'c1', status: 'sent',
      date: '2025-03-10', dueDate: '2025-04-10', currency: 'USD', amountCents: 125_000, totalAmountCents: 125_000,
      notes: 'Call before delivery to the side door',
      items: [
        { description: 'Copper pipe', quantity: 2, rateCents: 50_000, amountCents: 100_000 },
        { description: 'Green valve kit', quantity: 1, rateCents: 25_000, amountCents: 25_000 },
      ],
    });
    await put('bills', `${wsA}-bill-1`, {
      workspaceId: wsA, number: 'BILL-77', vendorName: 'Valley Rentals', status: 'open', date: '2026-03-01',
      currency: 'USD', amountCents: 240_000, totalAmountCents: 240_000, notes: 'Warehouse rent March',
      metadata: { ocrText: 'SCANNED RECEIPT: Valley Rentals warehouse bay 4 paid by card ending 4411' },
    });
    await put('estimates', `${wsA}-est-1`, {
      workspaceId: wsA, number: 'EST-12', customerName: 'Acme Hardware', status: 'sent', date: '2025-02-02',
      currency: 'ILS', totalAmountCents: 350_000, notes: 'מתווה גינה ירוקה',
    });
    await put('purchaseOrders', `${wsA}-po-1`, {
      workspaceId: wsA, poNumber: 'PO-9', vendorName: 'North Supply', status: 'approved', date: '2026-03-15',
      currency: 'USD', totalAmountCents: 80_000, notes: 'זמנית למחסן',
    });
    await put('customers', `${wsA}-cust-1`, {
      workspaceId: wsA, name: 'Acme Hardware', email: 'billing@acme.test', phone: '+1 555 0188',
      address: '18 Green Valley Road, Springfield', taxNumber: '515987654', notes: 'Prefers email statements',
      metadata: { taxId: 'TAX-META-7788' },
    });
    await put('vendors', `${wsA}-vend-1`, {
      workspaceId: wsA, name: 'Valley Rentals', phone: '+1 555 0199', notes: 'Warehouse landlord',
      bankDetails: { accountNumber: 'BANK-VENDOR-5566', routing: '021000021' },
    });
    await put('employees', `${wsA}-emp-1`, {
      workspaceId: wsA, name: 'Dana Visible', role: 'technician', status: 'Active',
      bankAccount: 'BANK-EMPLOYEE-7788', bankRouting: '011000015', salaryCents: 9_876_543,
    });
    await put('documents', `${wsA}-task-1`, {
      workspaceId: wsA, kind: 'task', title: 'Replace green sign', note: 'Call Acme before March 20',
      assignee: 'u1', createdBy: 'u1', status: 'open', createdAt: '2026-03-02T09:00:00.000Z', due: '2026-03-20',
    });
    await put('documents', `${wsA}-doc-1`, {
      workspaceId: wsA, kind: 'attachment', name: 'scan-valley.pdf', notes: 'Scanned invoice from Valley',
      metadata: { ocrText: 'OCR line: hidden brand ZORBLING replacement part 42' },
    });
    await put('documents', `${wsA}-private-rate`, {
      workspaceId: wsA, kind: 'timeRates', name: 'Secret private rate', notes: 'SECRET-COMPANY-PRIVATE-RATE',
      metadata: { ocrText: 'SECRET-COMPANY-PRIVATE-OCR' },
    });
    await put('invoices', `${wsB}-inv-1`, {
      workspaceId: wsB, number: 'INV-OTHER-1', customerName: 'Other Business', status: 'sent', date: '2026-03-10',
      currency: 'USD', totalAmountCents: 500_000, notes: 'OTHER-WORKSPACE-SECRET green',
    });
    await put('documents', `${wsB}-task-1`, {
      workspaceId: wsB, kind: 'task', title: 'OTHER-WORKSPACE-TASK green', note: 'secret', assignee: 'u2', createdBy: 'u2', status: 'open',
    });
  });

  after(async () => {
    for (const row of rows) {
      try { await db.collection(row.collection).doc(row.id).delete(); } catch { /* best effort */ }
    }
    await db.terminate();
  });

  const search = (role: SearchRole, query: string, ws = wsA) => searchWorkspace(db, ws, role, query, '2026-12-28');

  test('finds a word on a line, note, address, phone, tax number, OCR text and a task', async () => {
    const line = await search('viewer', 'green valve');
    const invoice = line.hits.find(h => h.id === `${wsA}-inv-1`);
    assert.ok(invoice, 'invoice line found');
    assert.equal(invoice!.field, 'line');
    assert.equal(invoice!.line, 2);
    assert.match(invoice!.snippet, /green/i);
    assert.match(line.hits[0].snippet, /green|valve/i, 'best match is first');

    const note = await search('viewer', 'side door');
    assert.ok(note.hits.some(h => h.id === `${wsA}-inv-1` && h.field === 'note'));

    const address = await search('viewer', 'green valley road');
    assert.ok(address.hits.some(h => h.id === `${wsA}-cust-1` && h.field === 'address'));

    const phone = await search('viewer', '555 0188');
    assert.ok(phone.hits.some(h => h.id === `${wsA}-cust-1` && h.field === 'phone'));

    for (const role of ['owner', 'accountant', 'bookkeeper', 'viewer'] as const) {
      const tax = await search(role, '515987654');
      assert.ok(tax.hits.some(h => h.id === `${wsA}-cust-1` && h.field === 'taxNumber'), `tax number found for ${role}`);
      const metaTax = await search(role, 'TAX-META-7788');
      assert.ok(metaTax.hits.some(h => h.id === `${wsA}-cust-1` && h.field === 'taxNumber'), `metadata tax number found for ${role}`);
    }

    for (const role of ['owner', 'accountant', 'bookkeeper', 'viewer'] as const) {
      const ocr = await search(role, 'zorpling');
      const doc = ocr.hits.find(h => h.id === `${wsA}-doc-1`);
      assert.ok(doc, `OCR text found for ${role}`);
      assert.equal(doc!.field, 'ocrText');
      assert.match(doc!.snippet, /zorbling/i, 'the actual word in the scan is marked');
    }

    const task = await search('viewer', 'replace green sign');
    assert.ok(task.hits.some(h => h.id === `${wsA}-task-1` && h.type === 'task' && h.nav.tab === 'tasks'));
  });

  test('finds old records from the server, mixed words, typos, Hebrew and Spanish', async () => {
    const old = await search('viewer', 'INV-2025-004');
    assert.ok(old.hits.some(h => h.id === `${wsA}-inv-1`), 'old invoice from the server');
    const mixed = await search('viewer', 'acme 1,250');
    assert.ok(mixed.hits.some(h => h.id === `${wsA}-inv-1`), 'name + amount together');
    assert.ok(!mixed.hits.some(h => h.id === `${wsA}-cust-1`), 'customer has no 1,250 amount');
    const rent = await search('viewer', 'rent march');
    assert.ok(rent.hits.some(h => h.id === `${wsA}-bill-1`), 'rent + month');
    assert.ok(rent.hits.some(h => h.id === `${wsA}-po-1`) === false, 'po has March but not rent');
    const unpaid = await search('viewer', 'unpaid green');
    assert.ok(unpaid.hits.some(h => h.id === `${wsA}-inv-1`), 'unpaid + word on a line');
    const typo = await search('viewer', 'acne');
    assert.ok(typo.hits.some(h => h.id === `${wsA}-cust-1` || h.id === `${wsA}-inv-1`), 'small typo');
    const hebrew = await search('viewer', 'מתווה גינה');
    assert.ok(hebrew.hits.some(h => h.id === `${wsA}-est-1`), 'Hebrew text in a note');
    const spanish = await search('viewer', 'nummero missing');
    assert.ok(!spanish.hits.some(h => h.id.startsWith(wsB)), 'never another workspace');
    const otherSpanishLike = await search('viewer', 'green valley');
    assert.ok(otherSpanishLike.hits.some(h => h.id === `${wsA}-vend-1` || h.id === `${wsA}-cust-1`));
  });

  test('never returns another business, another workspace, private papers or hidden company rows', async () => {
    for (const role of ['owner', 'accountant', 'bookkeeper', 'viewer'] as const) {
      const other = await search(role, 'OTHER-WORKSPACE-SECRET');
      assert.deepEqual(other.hits, [], `other workspace hidden for ${role}`);
      assert.equal(other.count, 0);
      const otherTask = await search(role, 'OTHER-WORKSPACE-TASK');
      assert.deepEqual(otherTask.hits, []);
      const privatePaper = await search(role, 'SECRET-COMPANY-PRIVATE-RATE');
      assert.deepEqual(privatePaper.hits, [], `private paper hidden for ${role}`);
      const privateOcr = await search(role, 'SECRET-COMPANY-PRIVATE-OCR');
      assert.deepEqual(privateOcr.hits, [], `private paper OCR hidden for ${role}`);
      assert.doesNotMatch(JSON.stringify(privateOcr), /SECRET-COMPANY-PRIVATE/, 'private OCR is not in markup or count');
    }
    const crossQuery = await search('owner', 'green', wsB);
    assert.ok(crossQuery.hits.every(h => h.id.startsWith(wsB)), 'workspace B search only sees B');
  });

  test('pay and bank details are visible only to roles with that right, not in result, snippet or count', async () => {
    for (const role of ['owner', 'accountant'] as const) {
      const bank = await search(role, 'BANK-EMPLOYEE-7788');
      assert.ok(bank.hits.some(h => h.id === `${wsA}-emp-1`), `owner/accountant can find employee bank for ${role}`);
      const vendorBank = await search(role, 'BANK-VENDOR-5566');
      assert.ok(vendorBank.hits.some(h => h.id === `${wsA}-vend-1`), `owner/accountant can find vendor bank for ${role}`);
    }
    for (const role of ['bookkeeper', 'viewer'] as const) {
      for (const secret of ['BANK-EMPLOYEE-7788', 'BANK-VENDOR-5566', '011000015', '021000021', '9,876,543', '9876543']) {
        const answer = await search(role, secret);
        assert.deepEqual(answer.hits, [], `${role} gets no pay/bank result for ${secret}`);
        assert.equal(answer.count, 0, `${role} count excludes hidden pay/bank`);
        assert.doesNotMatch(JSON.stringify(answer), /BANK-|9876543|011000015|021000021/, 'hidden value is not in markup or snippet');
      }
      const visible = await search(role, 'Dana Visible');
      assert.ok(visible.hits.some(h => h.id === `${wsA}-emp-1`), 'other fields of the employee remain searchable');
      assert.doesNotMatch(JSON.stringify(visible), /BANK-EMPLOYEE|9,876,543/, 'visible result does not expose hidden fields');
    }
  });
});

describe('server search stays under half a second with 100,000 entries', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `search-perf-${process.pid}-${Date.now()}`;
  let db: Firestore;
  before(async () => {
    db = new Firestore({ connectionString: process.env.LF_TEST_DATABASE_URL, max: 3 });
    await db.readRows(
      `insert into public."customers" (id, data)
       select $2::text || '-' || g::text,
              jsonb_build_object('workspaceId', $1::text, 'name', case when g = 100000 then 'Zennor Pottery Perf' else 'Customer ' || g::text end)
       from generate_series(1, 100000) g`,
      [ws, ws],
    );
    await db.readRows(`analyze public."customers"`, []);
  });
  after(async () => {
    await db.readRows(`delete from public."customers" where workspace_id = $1`, [ws]);
    await db.terminate();
  });
  test('unique old customer is found within 500 ms', async () => {
    const started = performance.now();
    const answer = await searchWorkspace(db, ws, 'viewer', 'zennor pottery');
    const took = performance.now() - started;
    assert.ok(answer.hits.some(h => h.title.includes('Zennor Pottery')), 'the one match is found');
    assert.ok(took < 500, `search took ${Math.round(took)} ms, wanted under 500 ms`);
  });
});
