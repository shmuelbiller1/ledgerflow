/**
 * C-78 (⚠️ AI #1 lane — strong review): a customer statement for one entity, the same in all four outputs — the
 * screen (StatementView), the server JSON (`loadStatement` behind GET /reports/statement), the PDF and the e-mailed
 * PDF — because all four run `scopeStatementDocuments` (src/lib/statementByEntity.ts) with the same entity
 * dimension, the same choices and the same credit rule.
 *
 * Worked figures (cents), Acme, period 2026-04-01 to 2026-06-30, entity dimension `world`:
 *   INV-A1 2026-04-02  World A  +10,000      INV-A2 2026-04-10  World A  +5,000
 *   INV-B1 2026-04-03  World B  +20,000      INV-U  2026-04-04  no label +3,000
 *   INV-M  2026-04-05  lines World A and World B, +7,000 → in no single-entity statement
 *   PAY-1  2026-04-20  posted 12,000: 8,000 to INV-A1, 4,000 to INV-B1
 *   CN-A   2026-04-25  1,000 crediting INV-A1 (no labels of its own → World A)
 *   World A: 10,000 + 5,000 − 8,000 − 1,000 = 6,000 (4,000 of PAY-1 is applied to documents outside it)
 *   World B: 20,000 − 4,000 = 16,000
 *   no entity label: 3,000
 *   whole account: 10,000 + 5,000 + 20,000 + 3,000 + 7,000 − 12,000 − 1,000 = 32,000
 */
import { stubFetch } from './helpers/dom';

/** The real fetch, taken before any test stubs it: the database routes below must reach their own server. */
const nativeFetch = globalThis.fetch;
import test, { after, afterEach, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import StatementView from '../components/reporting/StatementView';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { makeCreditNote, makeCustomer, makeInvoice, makePayment } from './fixtures';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { pdfText } from './helpers/pdfText';
import { resolveStatementEntity } from '../lib/statementScope';
import { UNLABELLED_ENTITY, creditSourceDocumentId, statementEntityChoices, statementEntityDimension } from '../lib/statementByEntity';
import { StatementEntityError, StatementScopeError, loadStatement } from '../server/services/statementService';
import { generateDocumentPdf, layoutDocumentPdf, labelBranding, type PdfWorkspace } from '../server/services/pdfService';
import { emailStatements } from '../server/services/documentEmailService';
import { setMailTransportForTests } from '../server/services/mailer';
import type { Firestore } from '../server/db/firestore';
import type { Invoice, Workspace } from '../types';

const WS = 'ws_c78';
const OTHER_WS = 'ws_c78_other';
const ACME = 'c78_acme';
const PERIOD = { startDate: '2026-04-01', endDate: '2026-06-30' };

const item = (amountCents: number, world?: string) => ({ description: 'Work', quantity: 1, unitPriceCents: amountCents, amountCents, ...(world ? { dimensions: { world } } : {}) });
const inv = (id: string, date: string, items: ReturnType<typeof item>[]) => makeInvoice({
  id, number: id, customerId: ACME, customerName: 'Acme', workspaceId: WS, status: 'sent', date,
  amountCents: items.reduce((sum, i) => sum + i.amountCents, 0), items: items as unknown as Invoice['items'],
});
const INVOICES = [
  inv('INV-A1', '2026-04-02', [item(10_000, 'World A')]),
  inv('INV-A2', '2026-04-10', [item(5_000, 'World A')]),
  inv('INV-B1', '2026-04-03', [item(20_000, 'World B')]),
  inv('INV-U', '2026-04-04', [item(3_000)]),
  inv('INV-M', '2026-04-05', [item(4_000, 'World A'), item(3_000, 'World B')]),
];
const PAYMENTS = [makePayment({
  id: 'PAY-1', reference: 'PAY-1', contactId: ACME, workspaceId: WS, direction: 'received', status: 'posted', date: '2026-04-20', amountCents: 12_000,
  allocations: [{ documentId: 'INV-A1', documentType: 'invoice', amountCents: 8_000 }, { documentId: 'INV-B1', documentType: 'invoice', amountCents: 4_000 }], unappliedCents: 0,
})];
const CREDITS = [makeCreditNote({ id: 'CN-A', number: 'CN-A', customerId: ACME, workspaceId: WS, invoiceId: 'INV-A1', amountCents: 1_000, remainingCents: 0, date: '2026-04-25', status: 'applied' })];

const WORKSPACE = {
  name: 'Group Books', currency: 'USD', timezone: 'UTC',
  dimensions: [{ id: 'world', name: 'Entity', isWorld: true }],
  // C-99: World A's legal name; AUP-01: World A's own footer and language on its documents
  entityProfiles: { labels: { 'world:World A': { legalName: 'World A Trading Ltd' } } },
  brandingProfiles: { labels: { 'world:World A': { footer: 'World A Trading Ltd - registered office Haifa' } } },
};

/** The few reads `loadStatement` and `emailStatements` make, over plain arrays (no database needed). */
function fakeDb(extraCustomers: Record<string, Record<string, unknown>> = {}) {
  const tables: Record<string, Record<string, Record<string, unknown>>> = {
    workspaces: { [WS]: WORKSPACE, [OTHER_WS]: { name: 'Other', currency: 'USD' } },
    customers: { [ACME]: { workspaceId: WS, name: 'Acme', email: 'ap@acme.test' }, ...extraCustomers },
    vendors: {},
    invoices: Object.fromEntries(INVOICES.map(d => [d.id, { ...d }])),
    payments: Object.fromEntries(PAYMENTS.map(d => [d.id, { ...d }])),
    creditNotes: Object.fromEntries(CREDITS.map(d => [d.id, { ...d }])),
    vendorCredits: {},
    emailEvents: {},
  };
  const snap = (id: string, data: Record<string, unknown> | undefined) => ({ id, exists: data !== undefined, data: () => (data ? structuredClone(data) : undefined) });
  const query = (name: string, filters: Array<[string, string, unknown]>) => ({
    where: (field: string, op: string, value: unknown) => query(name, [...filters, [field, op, value]]),
    limit: () => query(name, filters),
    get: async () => {
      const docs = Object.entries(tables[name] || {})
        .filter(([, row]) => filters.every(([f, op, v]) => (op === 'in' ? (v as unknown[]).includes(row[f]) : row[f] === v)))
        .map(([id, row]) => snap(id, row));
      return { docs, empty: docs.length === 0, size: docs.length };
    },
  });
  let n = 0;
  return {
    tables,
    collection: (name: string) => ({
      doc: (id = `auto_${++n}`) => ({
        id,
        get: async () => snap(id, tables[name]?.[id]),
        set: async (data: Record<string, unknown>) => { (tables[name] ||= {})[id] = data; },
      }),
      where: (field: string, op: string, value: unknown) => query(name, [[field, op, value]]),
    }),
  } as unknown as Firestore & { tables: typeof tables };
}

describe('C-78: one entity, one statement, in every output', () => {
  afterEach(() => { cleanup(); setMailTransportForTests(null); });

  test('the shared rules: the entity dimension, the choices the server accepts, the credit rule, the asked-for label', () => {
    assert.equal(statementEntityDimension(WORKSPACE), 'world');
    assert.equal(statementEntityDimension({ dimensions: [{ id: 'company', isWorld: true }] }), 'company');
    assert.equal(statementEntityDimension(null), 'world');
    assert.deepEqual(statementEntityChoices([...INVOICES, ...CREDITS], 'world'), ['World A', 'World B', UNLABELLED_ENTITY]);
    assert.equal(creditSourceDocumentId(CREDITS[0]), 'INV-A1');
    assert.equal(creditSourceDocumentId({ billId: 'B-1' }), 'B-1');
    assert.equal(creditSourceDocumentId({}), undefined);
    assert.deepEqual(resolveStatementEntity(undefined), {});
    assert.deepEqual(resolveStatementEntity('  World A '), { entity: 'World A' });
    assert.ok('error' in resolveStatementEntity(['World A', 'World B']), 'a repeated parameter is refused, not read as the whole account');
    assert.ok('error' in resolveStatementEntity('x'.repeat(201)));
    assert.ok('error' in resolveStatementEntity('World\nA'));
  });

  test('the JSON (loadStatement): World A 6,000, World B 16,000, unlabelled 3,000, whole account 32,000', async () => {
    const db = fakeDb();
    const close = async (entity?: string) => (await loadStatement(db, WS, ACME, { ...PERIOD, entity }, 'customer'))!;
    const a = await close('World A');
    assert.equal(a.endingBalanceCents, 6_000);
    assert.deepEqual(a.statement.entries.map(e => [e.reference, e.runningBalanceCents]), [['INV-A1', 10_000], ['INV-A2', 15_000], ['PAY-1', 7_000], ['CN-A', 6_000]]);
    assert.deepEqual(a.scope, { ...PERIOD, entity: 'World A' });
    assert.deepEqual(a.entity, {
      label: 'World A', name: 'World A Trading Ltd', dimensionId: 'world',
      paymentsWithoutScope: 1, paymentsWithoutScopeCents: 4_000, allocatedElsewhereCents: 4_000, unappliedCents: 0, mixedLabelDocuments: 1,
      // #1293 audit B1: what the whole account owes, since World A leaves out PAY-1's 40.00 applied to World B
      accountBalanceCents: 32_000,
    });
    assert.equal((await close('World B')).endingBalanceCents, 16_000);
    const unlabelled = await close(UNLABELLED_ENTITY);
    assert.equal(unlabelled.endingBalanceCents, 3_000);
    assert.equal(unlabelled.entity?.name, undefined, 'the unlabelled documents have no entity name');
    const whole = await close();
    assert.equal(whole.endingBalanceCents, 32_000);
    assert.equal(whole.entity, undefined, 'the whole account answers as before');
    assert.equal(whole.pdf.entity, undefined);
    // the stored payment is not changed by scoping a copy of it
    assert.equal((db as unknown as { tables: Record<string, Record<string, { amountCents: number }>> }).tables.payments['PAY-1'].amountCents, 12_000);
  });

  test('refused: an entity not on this contact\'s documents, a malformed entity; another workspace\'s contact is not found', async () => {
    const db = fakeDb({ c78_elsewhere: { workspaceId: OTHER_WS, name: 'Not here' } });
    await assert.rejects(loadStatement(db, WS, ACME, { ...PERIOD, entity: 'World Z' }), StatementEntityError);
    await assert.rejects(loadStatement(db, WS, ACME, { ...PERIOD, entity: ['World A', 'World B'] }), StatementScopeError);
    assert.equal(await loadStatement(db, WS, 'c78_elsewhere', { ...PERIOD, entity: 'World A' }), null, 'another workspace\'s contact answers like a missing one');
    assert.equal(await loadStatement(db, OTHER_WS, ACME, { ...PERIOD, entity: 'World A' }), null, 'and so does this contact asked for from the other workspace');
  });

  test('the PDF: the entity\'s legal name beside the period, its branding, only its rows, balance 60.00', async () => {
    const loaded = (await loadStatement(fakeDb(), WS, ACME, { ...PERIOD, entity: 'World A' }, 'customer'))!;
    const layout = layoutDocumentPdf('statement', loaded.pdf, WORKSPACE as PdfWorkspace);
    assert.deepEqual(layout.meta.find(([label]) => label === 'Entity'), ['Entity', 'World A Trading Ltd']);
    assert.equal(layout.footer, 'World A Trading Ltd - registered office Haifa', 'World A prints with its own branding (AUP-01)');
    assert.equal(labelBranding(loaded.pdf, WORKSPACE as PdfWorkspace).footer, layout.footer);
    assert.equal(layout.summary.at(-1)?.value, 'USD 60.00');
    const text = pdfText(await generateDocumentPdf('statement', loaded.pdf, WORKSPACE as PdfWorkspace, { language: 'en' }));
    assert.match(text, /Entity: World A Trading Ltd/);
    assert.match(text, /USD 60\.00/);
    for (const ref of ['INV-A1', 'INV-A2', 'PAY-1', 'CN-A']) assert.ok(text.includes(ref), `${ref} is World A's`);
    for (const ref of ['INV-B1', 'INV-U', 'INV-M']) assert.ok(!text.includes(ref), `${ref} is not World A's`);
    // the unlabelled documents' statement says so, in both languages
    const unlabelled = (await loadStatement(fakeDb(), WS, ACME, { ...PERIOD, entity: UNLABELLED_ENTITY }, 'customer'))!;
    assert.deepEqual(layoutDocumentPdf('statement', unlabelled.pdf, WORKSPACE as PdfWorkspace).meta.find(([label]) => label === 'Entity'), ['Entity', 'No entity label']);
    assert.deepEqual(layoutDocumentPdf('statement', unlabelled.pdf, WORKSPACE as PdfWorkspace, { language: 'he' }).meta.find(([label]) => label === 'ישות'), ['ישות', 'ללא תווית ישות']);
    // #1293 audit B1: World A leaves out PAY-1's 40.00 applied to World B, so the whole account's 320.00 is printed beside it
    assert.deepEqual(layout.meta.at(-1), ['Whole account balance (all entities, all payments)', 'USD 320.00']);
    // the whole account prints no entity line, exactly as before
    const whole = (await loadStatement(fakeDb(), WS, ACME, PERIOD, 'customer'))!;
    assert.ok(!layoutDocumentPdf('statement', whole.pdf, WORKSPACE as PdfWorkspace).meta.some(([label]) => label === 'Entity'));
    assert.ok(!layoutDocumentPdf('statement', whole.pdf, WORKSPACE as PdfWorkspace).meta.some(([label]) => label.startsWith('Whole account')));
  });

  test('#1293 audit B1: an entity statement never asks for money the customer already paid', async () => {
    // 2 Apr: Paidup pays 1,000.00 and nothing is applied; 5 Apr: World A invoices 1,000.00. The whole account owes 0.
    const db = fakeDb({ c78_paid: { workspaceId: WS, name: 'Paidup', email: 'ap@paidup.test' } });
    db.tables.invoices['INV-P'] = { ...makeInvoice({ id: 'INV-P', number: 'INV-P', customerId: 'c78_paid', customerName: 'Paidup', workspaceId: WS, status: 'sent', date: '2026-04-05',
      amountCents: 100_000, items: [item(100_000, 'World A')] as unknown as Invoice['items'] }) };
    db.tables.payments['PAY-P'] = { ...makePayment({ id: 'PAY-P', reference: 'PAY-P', contactId: 'c78_paid', workspaceId: WS, direction: 'received', status: 'posted', date: '2026-04-02',
      amountCents: 100_000, allocations: [], unappliedCents: 100_000 }) };
    const loaded = (await loadStatement(db, WS, 'c78_paid', { ...PERIOD, entity: 'World A' }, 'customer'))!;
    assert.equal(loaded.endingBalanceCents, 100_000, 'World A on its own still shows its invoice');
    assert.equal(loaded.entity?.accountBalanceCents, 0);
    // the PDF says what the whole account owes, in English and Hebrew
    assert.deepEqual(layoutDocumentPdf('statement', loaded.pdf, WORKSPACE as PdfWorkspace).meta.at(-1), ['Whole account balance (all entities, all payments)', 'USD 0.00']);
    assert.deepEqual(layoutDocumentPdf('statement', loaded.pdf, WORKSPACE as PdfWorkspace, { language: 'he' }).meta.at(-1), ['יתרת החשבון כולו (כל הישויות וכל התשלומים)', 'USD 0.00']);
    // and e-mailing World A's statements does not send it
    const sent: unknown[] = [];
    setMailTransportForTests(async message => { sent.push(message); return { delivered: true, provider: 'test', messageId: `m${sent.length}` }; });
    const result = await emailStatements(db, { workspaceId: WS, uid: 'system', system: true, customerIds: ['c78_paid', ACME], ...PERIOD, entity: 'World A' });
    assert.deepEqual(result.skipped.map(s => s.id), ['c78_paid']);
    assert.match(result.skipped[0].reason, /^the whole account owes .*0\.00, less than this entity statement's .*1,000\.00$/);
    assert.deepEqual(result.sent.map(s => s.id), [ACME], 'Acme owes 320.00 in all, more than World A\'s 60.00, so it still goes');
    assert.equal(sent.length, 1);
    // #1293 audit S2: the log says which statement went out
    const logged = Object.values(db.tables.emailEvents).find(e => e.customerId === ACME && e.event === 'sent');
    assert.equal(logged?.entity, 'World A');
    assert.deepEqual(logged?.period, PERIOD);
  });

  test('#1297 audit: an unattached credit note is left out too, and the guard compares balances, not payments', async () => {
    // 2 Apr: a goodwill credit of 1,000.00 attached to no invoice; 5 Apr: World A invoices 1,000.00. The whole account owes 0.
    const db = fakeDb({ c78_credited: { workspaceId: WS, name: 'Credited', email: 'ap@credited.test' } });
    db.tables.invoices['INV-C'] = { ...makeInvoice({ id: 'INV-C', number: 'INV-C', customerId: 'c78_credited', customerName: 'Credited', workspaceId: WS, status: 'sent', date: '2026-04-05',
      amountCents: 100_000, items: [item(100_000, 'World A')] as unknown as Invoice['items'] }) };
    db.tables.creditNotes['CN-G'] = { ...makeCreditNote({ id: 'CN-G', number: 'CN-G', customerId: 'c78_credited', workspaceId: WS, amountCents: 100_000, remainingCents: 100_000, date: '2026-04-02', status: 'open' }) };
    const loaded = (await loadStatement(db, WS, 'c78_credited', { ...PERIOD, entity: 'World A' }, 'customer'))!;
    assert.equal(loaded.endingBalanceCents, 100_000);
    assert.equal(loaded.entity?.accountBalanceCents, 0);
    assert.deepEqual(layoutDocumentPdf('statement', loaded.pdf, WORKSPACE as PdfWorkspace).meta.at(-1), ['Whole account balance (all entities, all payments)', 'USD 0.00']);
    const sent: unknown[] = [];
    setMailTransportForTests(async message => { sent.push(message); return { delivered: true, provider: 'test', messageId: `m${sent.length}` }; });
    const result = await emailStatements(db, { workspaceId: WS, uid: 'system', system: true, customerIds: ['c78_credited'], ...PERIOD, entity: 'World A' });
    assert.deepEqual(result.skipped.map(s => s.id), ['c78_credited'], 'not sent: the whole account owes nothing');
    assert.equal(sent.length, 0);
    // the unlabelled documents' statement of the main fixture: it prints the whole account beside its own balance
    const unlabelled = (await loadStatement(fakeDb(), WS, ACME, { ...PERIOD, entity: UNLABELLED_ENTITY }, 'customer'))!;
    assert.equal(unlabelled.endingBalanceCents, 3_000);
    assert.deepEqual(layoutDocumentPdf('statement', unlabelled.pdf, WORKSPACE as PdfWorkspace).meta.at(-1), ['Whole account balance (all entities, all payments)', 'USD 320.00']);
  });

  test('the e-mail: World A\'s PDF goes out with balance 60.00; a customer without World A is skipped, not sent an empty statement', async () => {
    const sent: Array<{ to: string; attachments?: Array<{ content: Buffer }> }> = [];
    setMailTransportForTests(async message => { sent.push(message as typeof sent[number]); return { delivered: true, provider: 'test', messageId: `m${sent.length}` }; });
    const db = fakeDb({ c78_beta: { workspaceId: WS, name: 'Beta', email: 'ap@beta.test' } });
    const result = await emailStatements(db, { workspaceId: WS, uid: 'system', system: true, customerIds: [ACME, 'c78_beta'], ...PERIOD, entity: 'World A' });
    assert.deepEqual(result.sent.map(s => s.id), [ACME]);
    assert.deepEqual(result.skipped, [{ id: 'c78_beta', name: 'c78_beta', reason: 'no documents for this entity' }]);
    assert.equal(sent.length, 1);
    const text = pdfText(sent[0].attachments![0].content);
    assert.match(text, /Entity: World A Trading Ltd/);
    assert.match(text, /USD 60\.00/);
    assert.ok(!text.includes('INV-B1'));
  });

  test('the screen: World A shows 60.00 and the PDF, preview and e-mail are on, carrying the entity', async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    const before = globalThis.fetch;
    stubFetch(404);
    const stub = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: typeof init?.body === 'string' ? init.body : undefined });
      return stub(input, init);
    }) as typeof fetch;
    const realConfirm = window.confirm;
    window.confirm = () => true;
    try {
      // a signed-in owner (viewers get no e-mail button), on the multi-entity books
      setComponentWorkspace('owner', 'USD');
      useAuthStore.setState({ currentWorkspaceId: WS, workspaces: [{ id: WS, ...WORKSPACE, uid: 'test-user', roles: { 'test-user': 'owner' } } as unknown as Workspace] });
      useLedgerStore.setState({ customers: [makeCustomer({ id: ACME, name: 'Acme', workspaceId: WS })], vendors: [], invoices: INVOICES, bills: [], payments: PAYMENTS, creditNotes: CREDITS, vendorCredits: [] });
      render(<StatementView startDate={PERIOD.startDate} endDate={PERIOD.endDate} />);
      fireEvent.change(screen.getByLabelText(/Select Customer/), { target: { value: ACME } });
      assert.match(screen.getByText('Ending Outstanding Balance').parentElement!.textContent || '', /\$320\.00/);
      fireEvent.change(screen.getByLabelText('Entity label for this statement'), { target: { value: 'World A' } });
      assert.match(screen.getByText('Ending Outstanding Balance').parentElement!.textContent || '', /\$60\.00/, 'the screen agrees with the JSON, the PDF and the e-mail');
      const download = screen.getByRole('button', { name: /Download PDF/ });
      const preview = screen.getByRole('button', { name: /Preview PDF/ });
      assert.equal((download as HTMLButtonElement).disabled, false, 'C-78: the PDF follows the entity instead of being switched off');
      assert.equal((preview as HTMLButtonElement).disabled, false);
      assert.ok(screen.getByRole('button', { name: /Email statement/ }), 'the customer statement can be e-mailed from here');
      assert.match(screen.getByTestId('statement-entity-note').textContent || '', /The PDF and e-mailed statements cover the same entity\./);
      fireEvent.click(download);
      await new Promise(resolve => setTimeout(resolve, 20));
      const pdfCall = calls.find(c => c.url.includes('/documents/statement/'));
      assert.ok(pdfCall, `the PDF was asked for (calls: ${calls.map(c => c.url).join(', ')})`);
      const query = new URL(pdfCall!.url, 'http://x').searchParams;
      assert.deepEqual([query.get('startDate'), query.get('endDate'), query.get('entity')], [PERIOD.startDate, PERIOD.endDate, 'World A']);
      fireEvent.click(screen.getByRole('button', { name: /Email statement/ }));
      await new Promise(resolve => setTimeout(resolve, 20));
      const mailCall = calls.find(c => c.url.endsWith(`/workspaces/${WS}/emails/statements`));
      assert.ok(mailCall, `the e-mail was asked for (calls: ${calls.map(c => c.url).join(', ')})`);
      assert.deepEqual(JSON.parse(mailCall!.body || '{}'), { customerIds: [ACME], ...PERIOD, entity: 'World A' });
    } finally {
      // put back what was there before the stub, not the stub (the database tests below need the real fetch)
      globalThis.fetch = before;
      window.confirm = realConfirm;
    }
  });
});

const url = process.env.LF_TEST_DATABASE_URL;

describe('C-78 routes on a real database: GET /reports/statement and GET /documents/statement/:id/pdf with ?entity=', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const OWNER = 'owner-c78';
  const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const ws = `${WS}_${RUN}`;
  const other = `${OTHER_WS}_${RUN}`;
  const acme = `${ACME}_${RUN}`;
  const rid = (id: string) => `${id}_${RUN}`;
  let server: import('node:http').Server;
  let base = '';
  let db: import('../server/db/pgFirestore').Firestore;
  const get = (path: string) => nativeFetch(`${base}${path}`, { headers: { 'x-test-uid': OWNER } });
  const json = (q: string) => get(`/api/v1/reports/statement?workspaceId=${ws}&type=customer&contactId=${acme}&startDate=${PERIOD.startDate}&endDate=${PERIOD.endDate}${q}`);
  const pdf = (q: string) => get(`/api/v1/documents/statement/${acme}/pdf?workspaceId=${ws}&startDate=${PERIOD.startDate}&endDate=${PERIOD.endDate}${q}`);

  before(async () => {
    process.env.DATABASE_URL = url;
    const express = (await import('express')).default;
    const { reportRouter } = await import('../server/routes/reportRoutes');
    const { documentRouter } = await import('../server/routes/documentRoutes');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ uid: OWNER, members: [OWNER], ...WORKSPACE });
    await db.collection('workspaces').doc(other).set({ uid: 'owner-2', name: 'Other', currency: 'USD', members: ['owner-2'] });
    await db.collection('customers').doc(acme).set({ workspaceId: ws, name: 'Acme' });
    await db.collection('customers').doc(rid('elsewhere')).set({ workspaceId: other, name: 'Not here' });
    // the fixture's ids made unique to this run, links between documents kept
    const relink = (doc: object): Record<string, unknown> => JSON.parse(JSON.stringify(doc).replace(/"(INV-[A-Z0-9]+|PAY-1|CN-A)"/g, (_m, id: string) => `"${rid(id)}"`).replaceAll(`"${ACME}"`, `"${acme}"`).replaceAll(`"${WS}"`, `"${ws}"`));
    for (const d of INVOICES) await db.collection('invoices').doc(rid(d.id)).set({ ...relink(d), number: d.number });
    for (const p of PAYMENTS) await db.collection('payments').doc(rid(p.id)).set({ ...relink(p), reference: p.reference });
    for (const c of CREDITS) await db.collection('creditNotes').doc(rid(c.id)).set({ ...relink(c), number: c.number });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: String(req.header('x-test-uid')) }; next(); });
    app.use('/api/v1/reports', reportRouter);
    app.use('/api/v1/documents', documentRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
  });

  after(async () => {
    server?.close();
    for (const table of ['invoices', 'payments', 'creditNotes', 'customers', 'workspaces']) {
      await db.pool.query(`delete from public."${table}" where workspace_id = any($1) or id = any($1)`, [[ws, other]]).catch(() => {});
    }
    const { getSupabase } = await import('../lib/db/client');
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
    await db.terminate();
  });

  test('the JSON: World A closes at 6,000 with what it leaves out; the whole account still closes at 32,000', async () => {
    const res = await json('&entity=World%20A');
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.endingBalanceCents, 6_000);
    assert.deepEqual([body.entity.label, body.entity.name, body.entity.allocatedElsewhereCents, body.entity.mixedLabelDocuments], ['World A', 'World A Trading Ltd', 4_000, 1]);
    const whole = await (await json('')).json();
    assert.equal(whole.endingBalanceCents, 32_000);
    assert.equal(whole.entity, undefined);
  });

  test('the PDF: Entity: World A Trading Ltd, balance 60.00, none of World B\'s rows', async () => {
    const res = await pdf('&entity=World%20A');
    assert.equal(res.status, 200, await res.clone().text());
    const text = pdfText(Buffer.from(await res.arrayBuffer()));
    assert.match(text, /Entity: World A Trading Ltd/);
    assert.match(text, /USD 60\.00/);
    assert.ok(!text.includes('INV-B1'));
  });

  test('refused by both: an entity not on the contact\'s documents, a repeated entity; another workspace\'s contact is not found', async () => {
    assert.equal((await json('&entity=World%20Z')).status, 400);
    assert.equal((await pdf('&entity=World%20Z')).status, 400);
    assert.equal((await pdf('&entity=World%20A&entity=World%20B')).status, 400);
    assert.equal((await json('&entity=World%20A&entity=World%20B')).status, 400);
    assert.equal((await get(`/api/v1/reports/statement?workspaceId=${ws}&type=customer&contactId=${rid('elsewhere')}&entity=World%20A`)).status, 404);
    assert.equal((await get(`/api/v1/documents/statement/${rid('elsewhere')}/pdf?workspaceId=${ws}&entity=World%20A`)).status, 404);
  });
});

describe('the rest of the #1293 audit (AI #3): what an entity statement leaves out is said on paper; nits 1–3', () => {
  test('the PDF says under the statement what it leaves out, in English and Hebrew; the whole account prints no such block', async () => {
    // Acme's World A: PAY-1's 40.00 is applied to World B, and INV-M is split between the two
    const acme = (await loadStatement(fakeDb(), WS, ACME, { ...PERIOD, entity: 'World A' }, 'customer'))!;
    assert.deepEqual(layoutDocumentPdf('statement', acme.pdf, WORKSPACE as PdfWorkspace).entityNote, [
      'USD 40.00 of payments was applied to other entities\' documents.',
      '1 document carries more than one entity and is in no entity\'s statement.',
    ]);
    const he = layoutDocumentPdf('statement', acme.pdf, WORKSPACE as PdfWorkspace, { language: 'he' }).entityNote!;
    assert.equal(he.length, 2);
    assert.match(he[0], /USD 40\.00 מהתשלומים הוקצו/);
    const text = pdfText(await generateDocumentPdf('statement', acme.pdf, WORKSPACE as PdfWorkspace, { language: 'en' }));
    assert.match(text, /Not in this statement/);
    assert.match(text, /applied to other entities' documents/);
    // money paid and applied to nothing is named too (the whole account's 0.00 is in the details, from #1297)
    const db = fakeDb({ c78_gamma: { workspaceId: WS, name: 'Gamma' } });
    db.tables.invoices['INV-G'] = { ...makeInvoice({ id: 'INV-G', number: 'INV-G', customerId: 'c78_gamma', customerName: 'Gamma', workspaceId: WS, status: 'sent', date: '2026-04-05', amountCents: 100_000, items: [item(100_000, 'World A')] as unknown as Invoice['items'] }) };
    db.tables.payments['PAY-G'] = { ...makePayment({ id: 'PAY-G', reference: 'PAY-G', contactId: 'c78_gamma', workspaceId: WS, direction: 'received', status: 'posted', date: '2026-04-02', amountCents: 100_000, allocations: [], unappliedCents: 100_000 }) };
    const gamma = (await loadStatement(db, WS, 'c78_gamma', { ...PERIOD, entity: 'World A' }, 'customer'))!;
    assert.deepEqual(layoutDocumentPdf('statement', gamma.pdf, WORKSPACE as PdfWorkspace).entityNote, [
      'USD 1,000.00 was paid but not yet applied to any document. It lowers the whole account balance, not this entity\'s.',
    ]);
    const whole = (await loadStatement(fakeDb(), WS, ACME, PERIOD, 'customer'))!;
    assert.equal(layoutDocumentPdf('statement', whole.pdf, WORKSPACE as PdfWorkspace).entityNote, undefined);
  });

  test('S1 end to end: the server statement reports a yen payment applied elsewhere in dollars', async () => {
    const db = fakeDb();
    // ¥100,000 at 0.0067 = $670.00, all of it applied to World B's invoice
    db.tables.payments['PAY-Y'] = { ...makePayment({ id: 'PAY-Y', reference: 'PAY-Y', contactId: ACME, workspaceId: WS, direction: 'received', status: 'posted', date: '2026-04-21', amountCents: 100_000, allocations: [{ documentId: 'INV-B1', documentType: 'invoice', amountCents: 100_000 }], unappliedCents: 0 }), currency: 'JPY', exchangeRate: 0.0067 };
    const a = (await loadStatement(db, WS, ACME, { ...PERIOD, entity: 'World A' }, 'customer'))!;
    assert.equal(a.entity?.allocatedElsewhereCents, 4_000 + 67_000);
  });

  test('nits 1–3: credits follow their document; a credit on a split invoice is counted; an entity with no profile prints its description', async () => {
    // nit 1: a credit with a source document does not make "(no entity label)" a choice; one crediting nothing does
    const labelled = [{ items: [{ dimensions: { world: 'World A' } }] }];
    assert.deepEqual(statementEntityChoices([...labelled, { invoiceId: 'INV-A1' }]), ['World A']);
    assert.deepEqual(statementEntityChoices([...labelled, { id: 'CN-X' }]), ['World A', UNLABELLED_ENTITY]);
    // nit 2: CN-M credits the split invoice INV-M: it is in no entity's statement and is counted with it
    const db = fakeDb();
    db.tables.creditNotes['CN-M'] = { ...makeCreditNote({ id: 'CN-M', number: 'CN-M', customerId: ACME, workspaceId: WS, invoiceId: 'INV-M', amountCents: 500, remainingCents: 0, date: '2026-04-26', status: 'applied' }) };
    const a = (await loadStatement(db, WS, ACME, { ...PERIOD, entity: 'World A' }, 'customer'))!;
    assert.equal(a.entity?.mixedLabelDocuments, 2);
    assert.equal(a.endingBalanceCents, 6_000, 'and World A\'s balance is unchanged');
    // nit 3: World B has no legal name; its label value's description is printed instead of the bare value
    db.tables.dimensionNodes = { n1: { id: 'World B', dimensionId: 'world', workspaceId: WS, description: 'World B Holdings (Eilat)' }, n2: { id: 'World B', dimensionId: 'world', workspaceId: OTHER_WS, description: 'Not ours' } };
    const b = (await loadStatement(db, WS, ACME, { ...PERIOD, entity: 'World B' }, 'customer'))!;
    assert.equal(b.entity?.name, 'World B Holdings (Eilat)');
    assert.deepEqual(layoutDocumentPdf('statement', b.pdf, WORKSPACE as PdfWorkspace).meta.find(([label]) => label === 'Entity'), ['Entity', 'World B Holdings (Eilat)']);
  });
});
