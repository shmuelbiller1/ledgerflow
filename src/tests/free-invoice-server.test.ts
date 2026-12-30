/**
 * Job 1: public `/make-invoice` server side — save behind a capability token, token-gated PDF from
 * the shared `generateDocumentPdf`, token-gated email through the shared template/renderer/mailer,
 * and no cross-record or recipient-override access. Also checks the shared PDF/email contract with
 * the main invoice entry point.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Firestore } from '../server/db/firestore';
import { pdfText } from './helpers/pdfText';
import {
  FreeInvoiceSaveSchema,
  PUBLIC_FREE_INVOICE_BUSINESS_NAME_MAX,
  PUBLIC_FREE_INVOICE_COLLECTION,
  PUBLIC_FREE_INVOICE_MAX_LINES,
  PublicFreeInvoiceError,
  buildPublicFreeInvoiceRecord,
  findPublicFreeInvoice,
  freeInvoiceFromInput,
  publicFreeInvoiceBusiness,
  publicFreeInvoiceEmailContent,
  publicFreeInvoicePdfDocument,
  publicFreeInvoicePdfWorkspace,
  purgeExpiredPublicFreeInvoices,
  renderPublicFreeInvoicePdf,
  sendPublicFreeInvoiceEmail,
} from '../server/services/freeInvoiceService';
import { createPublicFreeInvoiceRouter } from '../server/routes/publicFreeInvoiceRoutes';
import { generateDocumentPdf } from '../server/services/pdfService';
import { MailRejected, setMailTransportForTests } from '../server/services/mailer';
import type { MailMessage } from '../server/services/mailer';
import { resolveTemplate, renderEmail } from '../lib/emailTemplates';

type Row = Record<string, unknown>;

/** Minimal Firestore-shaped memory store for the three collections this route touches. */
function memoryDb() {
  const tables = new Map<string, Map<string, Row>>();
  const table = (name: string) => {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name)!;
  };
  const makeQuery = (name: string, filters: Array<(row: Row) => boolean> = []) => {
    let limitN = Infinity;
    const q = {
      where(field: string, op: string, value: unknown) {
        const next = (row: Row) => op === '==' ? row[field] === value
          : op === 'in' ? Array.isArray(value) && value.includes(row[field])
            : op === '<=' ? String(row[field]) <= String(value) : false;
        return makeQuery(name, [...filters, next]);
      },
      limit(n: number) { limitN = n; return q; },
      async get() {
        const docs = [...table(name).entries()].filter(([, row]) => filters.every(f => f(row))).slice(0, limitN)
          .map(([id, row]) => ({ id, data: () => structuredClone(row) }));
        return { docs, empty: docs.length === 0, size: docs.length };
      },
    };
    return q;
  };
  const db = {
    collection(name: string) {
      return {
        doc(id: string) {
          return {
            async set(row: Row) { table(name).set(id, structuredClone(row)); },
            async get() {
              const row = table(name).get(id);
              return { exists: row !== undefined, id, data: () => (row ? structuredClone(row) : undefined) };
            },
            async update(patch: Row) {
              const row = table(name).get(id);
              if (!row) throw new Error('NOT_FOUND');
              table(name).set(id, { ...row, ...patch });
            },
            async delete() { table(name).delete(id); },
          };
        },
        where(field: string, op: string, value: unknown) { return makeQuery(name).where(field, op, value); },
      };
    },
    async runTransaction(fn: (tx: {
      get: (ref: { get(): Promise<unknown> }) => Promise<unknown>;
      set: (ref: { set(row: Row): Promise<void> }, row: Row) => unknown;
      update: (ref: { update(patch: Row): Promise<void> }, patch: Row) => unknown;
    }) => Promise<unknown>) {
      const writes: Array<() => Promise<void>> = [];
      const tx = {
        get: (ref: { get(): Promise<unknown> }) => ref.get(),
        set: (ref: { set(row: Row): Promise<void> }, row: Row) => { writes.push(() => ref.set(row)); return tx; },
        update: (ref: { update(patch: Row): Promise<void> }, patch: Row) => { writes.push(() => ref.update(patch)); return tx; },
      };
      const result = await fn(tx);
      for (const write of writes) await write();
      return result;
    },
    tables,
  };
  return db as unknown as Firestore & { tables: Map<string, Map<string, Row>> };
}

const VALID = {
  from: 'Dana Design\n12 Herzl Street\nTel Aviv',
  to: 'Acme Ltd',
  number: 'INV-2026-0007',
  date: '2026-11-16',
  dueDate: '2026-11-30',
  currency: 'USD',
  taxRate: 17,
  customerEmail: 'Billing@Acme.test',
  lines: [
    { description: 'Logo design', quantity: 2, rateCents: 12_050 },
    { description: 'Business cards', quantity: 1, rateCents: 4_900 },
  ],
};

describe('public free invoice: pure record and shared PDF/email contract', () => {
  test('record stores only the token hash, uses the main invoice model fields and expires in 30 days', () => {
    const now = new Date('2026-12-21T10:00:00.000Z');
    const { record, token } = buildPublicFreeInvoiceRecord(VALID, now);
    assert.match(token, /^free_[a-f0-9]{64}$/);
    assert.equal(record.tokenHash.length, 64);
    assert.ok(!JSON.stringify(record).includes(token), 'the plaintext token is never stored');
    assert.equal(record.hashPrefix, record.tokenHash.slice(0, 6));
    assert.equal(record.expiresAt, '2027-01-20T10:00:00.000Z');
    assert.equal(record.customerEmail, 'billing@acme.test');
    assert.ok(!('workspaceId' in record) && !('workspaceId' in record.document), 'no workspace is attached');
    assert.equal(record.document.amountCents, 33_930);
    assert.equal(record.document.lineSumCents, 29_000);
    assert.equal(record.document.taxAmountCents, 4_930);
    assert.equal(record.document.taxVersion, 2);
    assert.equal(record.document.currency, 'USD');
    assert.equal(record.document.items?.length, 2);
    assert.equal(record.document.items?.[0]?.amountCents, 24_100);
    assert.equal(record.document.metadata?.source, 'free-invoice-maker');
  });

  test('works in JPY (whole yen) and KWD (three decimals) with hand-worked tax', () => {
    const jpy = buildPublicFreeInvoiceRecord({ ...VALID, currency: 'JPY', taxRate: 10, customerEmail: undefined, lines: [{ description: 'Design', quantity: 1, rateCents: 10_000 }] });
    assert.equal(jpy.record.document.amountCents, 11_000);
    assert.equal(jpy.record.document.taxAmountCents, 1_000);
    const kwd = buildPublicFreeInvoiceRecord({ ...VALID, currency: 'KWD', taxRate: 5, customerEmail: undefined, lines: [{ description: 'Design', quantity: 1, rateCents: 12_345 }] });
    assert.equal(kwd.record.document.lineSumCents, 12_345);
    assert.equal(kwd.record.document.taxAmountCents, 617);
    assert.equal(kwd.record.document.amountCents, 12_962);
  });

  test('invalid inputs are refused with the shared free-invoice reasons and extra keys are rejected', () => {
    for (const bad of [
      { ...VALID, to: ' ' },
      { ...VALID, date: '2026-02-30' },
      { ...VALID, dueDate: '2026-11-01' },
      { ...VALID, taxRate: 101 },
      { ...VALID, lines: [{ description: '', quantity: 1, rateCents: 100 }] },
      { ...VALID, lines: [{ description: 'x', quantity: 0, rateCents: 100 }] },
      { ...VALID, customerEmail: 'not-an-email' },
    ]) {
      const parsed = FreeInvoiceSaveSchema.parse(bad);
      assert.throws(() => freeInvoiceFromInput(parsed), (err: unknown) => err instanceof PublicFreeInvoiceError && err.status === 400);
    }
    assert.equal(FreeInvoiceSaveSchema.safeParse({ ...VALID, workspaceId: 'ws_other' }).success, false, 'no workspace or hidden field accepted');
    assert.equal(FreeInvoiceSaveSchema.safeParse({ ...VALID, lines: Array.from({ length: PUBLIC_FREE_INVOICE_MAX_LINES + 1 }, () => VALID.lines[0]) }).success, false, 'line count is bounded');
  });

  test('the public PDF document is in the main invoice shape and both entry points use the same generator', async () => {
    const { record } = buildPublicFreeInvoiceRecord({ ...VALID, customerEmail: undefined });
    const publicDoc = publicFreeInvoicePdfDocument(record);
    const ws = publicFreeInvoicePdfWorkspace(record);
    assert.ok(!('id' in publicDoc) && !JSON.stringify(publicDoc).includes(record.tokenHash), 'internal id and token hash never reach the PDF model');
    assert.ok(!('id' in publicDoc) && !JSON.stringify(publicDoc).includes(record.id) && !JSON.stringify(publicDoc).includes('publicFreeInvoices'));
    const fromPublic = await renderPublicFreeInvoicePdf(record, 'a4');
    // The main invoice PDF route passes a saved invoice in the same shape with an issued status.
    const fromMain = await generateDocumentPdf('invoice', { ...publicDoc, status: 'sent' }, ws, { language: 'en', paper: 'a4' });
    assert.equal(fromPublic.subarray(0, 5).toString(), '%PDF-');
    assert.equal(fromMain.subarray(0, 5).toString(), '%PDF-');
    const publicText = pdfText(fromPublic);
    const mainText = pdfText(fromMain);
    assert.equal(publicText, mainText, 'same generator and layout print the same figures and lines');
    for (const expected of [/INV-2026-0007/, /Acme Ltd/, /Dana Design/, /Logo design/, /Business cards/, /USD 290\.00/, /17%/, /USD 49\.30/, /USD 339\.30/]) {
      assert.match(publicText, expected);
    }
    assert.match(publicText, /12 Herzl Street/);
  });

  test('email content uses the shared invoice template and renders the same placeholders as main invoicing', () => {
    const { record } = buildPublicFreeInvoiceRecord(VALID);
    const content = publicFreeInvoiceEmailContent(record, 'https://app.test/pdf');
    const values = {
      company: 'Dana Design', customer: 'Acme Ltd', number: 'INV-2026-0007', amount: '$339.30', amount_due: '$339.30',
      due_date: '2026-11-30', days_overdue: '0', link: 'https://app.test/pdf',
    };
    assert.deepEqual(content, renderEmail(resolveTemplate('invoice'), values));
  });

  test('the sender name is one clean line with a bounded length in the PDF and email', () => {
    const long = publicFreeInvoiceBusiness({ from: `${'A'.repeat(300)}\r\n12 Main St` });
    assert.equal(long.name.length, PUBLIC_FREE_INVOICE_BUSINESS_NAME_MAX);
    assert.equal(long.address, '12 Main St');
    const dirty = publicFreeInvoiceBusiness({ from: 'Acme\u0000 Corp\u2028Billing\n1 Road' });
    assert.equal(dirty.name, 'Acme Corp Billing');
    assert.equal(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(dirty.name), false);
    const { record } = buildPublicFreeInvoiceRecord({ ...VALID, from: `${'Evil'.repeat(60)}\r\nBcc: victim@example.test\nStreet` });
    const content = publicFreeInvoiceEmailContent(record, 'https://app.test/pdf');
    assert.equal(/[\r\n]/.test(content.subject), false, 'no line break can reach the subject');
    assert.ok(content.subject.length < 200);
    const pdf = publicFreeInvoicePdfWorkspace(record);
    assert.equal(pdf.name.length, PUBLIC_FREE_INVOICE_BUSINESS_NAME_MAX);
  });
});

describe('public free invoice expiry purge', () => {
  test('an expired row is removed and a live row stays', async () => {
    const db = memoryDb();
    const now = new Date('2026-12-21T10:00:00.000Z');
    const expired = buildPublicFreeInvoiceRecord(VALID, new Date('2026-11-01T10:00:00.000Z'));
    const live = buildPublicFreeInvoiceRecord(VALID, new Date('2026-12-20T10:00:00.000Z'));
    await db.collection(PUBLIC_FREE_INVOICE_COLLECTION).doc(expired.record.id).set(expired.record as unknown as Row);
    await db.collection(PUBLIC_FREE_INVOICE_COLLECTION).doc(live.record.id).set(live.record as unknown as Row);

    assert.equal(await purgeExpiredPublicFreeInvoices(db, now), 1);
    const rows = db.tables.get(PUBLIC_FREE_INVOICE_COLLECTION)!;
    assert.equal(rows.has(expired.record.id), false, 'the expired row is removed');
    assert.equal(rows.has(live.record.id), true, 'the live row stays');
    assert.equal(await purgeExpiredPublicFreeInvoices(db, now), 0, 'a second pass removes nothing');
    assert.ok(await findPublicFreeInvoice(db, live.token, now), 'the live token still works');
  });
});

describe('public free invoice HTTP routes', () => {
  const db = memoryDb();
  const outbox: MailMessage[] = [];
  let server: Server;
  let base = '';
  const savedProvider = { RESEND: process.env.RESEND_API_KEY, POSTMARK: process.env.POSTMARK_SERVER_TOKEN, SENDGRID: process.env.SENDGRID_API_KEY };

  const post = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1', ...headers },
      body: JSON.stringify(body ?? {}),
    });
    const text = await res.text();
    let json: unknown = text;
    try { json = JSON.parse(text); } catch { /* keep text */ }
    return { status: res.status, json: json as Record<string, unknown>, text, headers: res.headers };
  };
  const save = async (body: unknown = VALID) => {
    const res = await post('/api/v1/invoices/public/free', body);
    return { ...res, token: typeof res.json.token === 'string' ? res.json.token : '' };
  };

  before(async () => {
    delete process.env.RESEND_API_KEY;
    delete process.env.POSTMARK_SERVER_TOKEN;
    delete process.env.SENDGRID_API_KEY;
    setMailTransportForTests(null);
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use('/api/v1/invoices/public/free', createPublicFreeInvoiceRouter(() => db));
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    setMailTransportForTests(null);
    server?.close();
    if (savedProvider.RESEND !== undefined) process.env.RESEND_API_KEY = savedProvider.RESEND;
    if (savedProvider.POSTMARK !== undefined) process.env.POSTMARK_SERVER_TOKEN = savedProvider.POSTMARK;
    if (savedProvider.SENDGRID !== undefined) process.env.SENDGRID_API_KEY = savedProvider.SENDGRID;
  });

  test('save returns a one-time token and stores only its hash; no workspace or token leaks into the record', async () => {
    const res = await save(VALID);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.match(res.token, /^free_[a-f0-9]{64}$/);
    assert.equal(res.json.emailAvailable, true);
    const rows = db.tables.get(PUBLIC_FREE_INVOICE_COLLECTION) || new Map();
    assert.equal(rows.size, 1);
    const [id, stored] = [...rows.entries()][0];
    assert.equal(stored.id, id);
    assert.equal(typeof stored.tokenHash, 'string');
    assert.ok(!JSON.stringify(stored).includes(res.token), 'no raw token stored');
    assert.ok(!('workspaceId' in stored));
    assert.equal((stored.document as Row).amountCents, 33_930);
    assert.ok(await findPublicFreeInvoice(db, res.token));
    assert.equal(await findPublicFreeInvoice(db, `free_${'0'.repeat(64)}`), null);
    assert.equal(await findPublicFreeInvoice(db, 'free_bad'), null);
  });

  test('invalid save is refused with 400 and writes nothing', async () => {
    const before = db.tables.get(PUBLIC_FREE_INVOICE_COLLECTION)!.size;
    const invalid = await save({ ...VALID, to: '' });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.error, 'Add who the invoice is for.');
    assert.equal((await save({ ...VALID, workspaceId: 'ws_1' })).status, 400);
    assert.equal((await save({ ...VALID, customerEmail: 'nope' })).status, 400);
    assert.equal((await save({ ...VALID, lines: [] })).status, 400);
    assert.equal(db.tables.get(PUBLIC_FREE_INVOICE_COLLECTION)!.size, before);
  });

  test('PDF is token-gated, comes from the shared generator, supports paper and leaks no internal ids', async () => {
    const a = await save(VALID);
    const b = await save({ ...VALID, to: 'Beta Ltd', number: 'INV-BETA', lines: [{ description: 'Beta work', quantity: 1, rateCents: 500 }] });
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    const res = await fetch(`${base}/api/v1/invoices/public/free/${a.token}/pdf`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/pdf');
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.match(res.headers.get('content-disposition') || '', /^inline; filename="invoice_INV-2026-0007\.pdf"$/);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
    const text = pdfText(bytes);
    for (const expected of [/Dana Design/, /Acme Ltd/, /Logo design/, /USD 339\.30/, /INV-2026-0007/]) assert.match(text, expected);
    assert.ok(!text.includes(a.token), 'the token is not printed on the PDF');
    assert.ok(!text.includes('publicFreeInvoices') && !/pfi_[a-f0-9]{24}/.test(text), 'internal id is not printed');
    // token B returns only B's document
    const other = await fetch(`${base}/api/v1/invoices/public/free/${b.token}/pdf`);
    const otherText = pdfText(Buffer.from(await other.arrayBuffer()));
    assert.match(otherText, /Beta Ltd/);
    assert.doesNotMatch(otherText, /Acme Ltd/);
    // Letter paper reaches the file; bad paper is refused
    const letter = await fetch(`${base}/api/v1/invoices/public/free/${a.token}/pdf?paper=letter`);
    const box = Buffer.from(await letter.arrayBuffer()).toString('latin1').match(/\/MediaBox\s*\[\s*0(?:\.0+)?\s+0(?:\.0+)?\s+([\d.]+)\s+([\d.]+)\s*\]/);
    assert.deepEqual([Number(box?.[1]), Number(box?.[2])], [612, 792]);
    assert.equal((await fetch(`${base}/api/v1/invoices/public/free/${a.token}/pdf?paper=a5`)).status, 400);
    // JSON format matches the main PDF route contract
    const json = await fetch(`${base}/api/v1/invoices/public/free/${a.token}/pdf?format=json`).then(r => r.json()) as { status: string; data: { filename: string; pdfBase64: string } };
    assert.equal(json.status, 'success');
    assert.equal(json.data.filename, 'invoice_INV-2026-0007.pdf');
    assert.ok(Buffer.from(json.data.pdfBase64, 'base64').subarray(0, 5).toString() === '%PDF-');
    // malformed, unknown and expired tokens all answer the same 404
    for (const bad of ['free_bad', `free_${'a'.repeat(64)}`]) {
      const nf = await fetch(`${base}/api/v1/invoices/public/free/${bad}/pdf`);
      assert.equal(nf.status, 404);
      assert.deepEqual(await nf.json(), { error: 'Invoice not found' });
    }
  });

  test('expired records stop working for PDF and email', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const { record, token } = buildPublicFreeInvoiceRecord(VALID, now);
    const expiredDb = memoryDb();
    await expiredDb.collection(PUBLIC_FREE_INVOICE_COLLECTION).doc(record.id).set(record as unknown as Row);
    assert.equal(await findPublicFreeInvoice(expiredDb, token, new Date('2026-02-01T00:00:00.000Z')), null);
    await assert.rejects(
      () => sendPublicFreeInvoiceEmail(expiredDb, token, 'https://app.test', new Date('2026-02-01T00:00:00.000Z')),
      (err: unknown) => err instanceof PublicFreeInvoiceError && err.status === 404,
    );
  });

  test('email refuses a missing address, refuses to override the recipient, fails cleanly without mail setup, and then sends the shared PDF', async () => {
    const noEmail = await save({ ...VALID, customerEmail: undefined });
    assert.equal(noEmail.status, 200);
    const missing = await post(`/api/v1/invoices/public/free/${noEmail.token}/email`, {});
    assert.equal(missing.status, 400);
    assert.match(String(missing.json.error), /email address/i);

    const saved = await save(VALID);
    assert.equal(saved.status, 200);
    // Not configured: clear 503 JSON, no mail transport call.
    const notConfigured = await post(`/api/v1/invoices/public/free/${saved.token}/email`, {});
    assert.equal(notConfigured.status, 503);
    assert.match(String(notConfigured.json.error), /Email sending is not set up yet/);
    assert.equal(outbox.length, 0);
    // A request cannot choose another recipient (strict empty body) and sends nothing.
    const override = await post(`/api/v1/invoices/public/free/${saved.token}/email`, { to: 'attacker@evil.test' });
    assert.equal(override.status, 400);
    assert.equal(outbox.length, 0);
    // Bad token is a uniform 404.
    const bad = await post('/api/v1/invoices/public/free/free_bad/email', {});
    assert.equal(bad.status, 404);

    setMailTransportForTests(async message => { outbox.push(message); return { delivered: true, provider: 'test', messageId: 'pub-1' }; });
    const sent = await post(`/api/v1/invoices/public/free/${saved.token}/email`, {});
    assert.equal(sent.status, 200, sent.text);
    assert.equal(sent.json.sent, true);
    assert.equal(sent.json.to, 'billing@acme.test');
    assert.equal(outbox.length, 1);
    const mail = outbox[0];
    assert.equal(mail.to, 'billing@acme.test');
    assert.equal(mail.subject, 'Invoice INV-2026-0007 from Dana Design');
    assert.match(String(mail.text), /Hello Acme Ltd/);
    assert.match(String(mail.text), /\/api\/v1\/invoices\/public\/free\/free_[a-f0-9]{64}\/pdf/);
    assert.equal(mail.attachments?.[0]?.filename, 'invoice_INV-2026-0007.pdf');
    const bytes = mail.attachments?.[0]?.content as Buffer;
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
    const text = pdfText(bytes);
    for (const expected of [/Dana Design/, /Acme Ltd/, /Logo design/, /USD 339\.30/]) assert.match(text, expected);
    const stored = [...(db.tables.get(PUBLIC_FREE_INVOICE_COLLECTION) || new Map()).values()].find(r => r.lastEmailedTo === 'billing@acme.test');
    assert.ok(stored?.lastEmailedAt);
    assert.equal(stored?.sendCount, 1);
  });
});

describe('public free invoice email abuse caps', () => {
  const start = async (limits: Parameters<typeof createPublicFreeInvoiceRouter>[1], baseDb = memoryDb()) => {
    const outbox: MailMessage[] = [];
    setMailTransportForTests(async message => { outbox.push(message); return { delivered: true, provider: 'test', messageId: `cap-${outbox.length}` }; });
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use('/api/v1/invoices/public/free', createPublicFreeInvoiceRouter(() => baseDb, limits));
    const server = app.listen(0);
    await new Promise<void>(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = async (path: string, body: unknown = {}) => {
      const res = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1' },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      let json: Record<string, unknown> = {};
      try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* keep empty */ }
      return { status: res.status, json, text };
    };
    const save = async (body: unknown = VALID) => {
      const res = await post('/api/v1/invoices/public/free', body);
      return { ...res, token: typeof res.json.token === 'string' ? res.json.token : '' };
    };
    const close = async () => {
      await new Promise<void>(resolve => server.close(() => resolve()));
      setMailTransportForTests(null);
    };
    return { db: baseDb, outbox, post, save, close };
  };

  test('one email send per token: a second send is refused and sends nothing', async () => {
    const h = await start({});
    try {
      const saved = await h.save(VALID);
      assert.equal(saved.status, 200, saved.text);
      const first = await h.post(`/api/v1/invoices/public/free/${saved.token}/email`);
      assert.equal(first.status, 200, first.text);
      const second = await h.post(`/api/v1/invoices/public/free/${saved.token}/email`);
      assert.equal(second.status, 409);
      assert.deepEqual(second.json, { error: 'This invoice has already been emailed. Save a new invoice to email it again.' });
      assert.equal(h.outbox.length, 1, 'no second message leaves');
      const stored = [...(h.db.tables.get(PUBLIC_FREE_INVOICE_COLLECTION) || new Map()).values()][0];
      assert.equal(stored.sendCount, 1);
    } finally { await h.close(); }
  });

  test('BUG-38: a refused message can be sent again; one nobody answered for cannot', async () => {
    const h = await start({ recipientDaily: 20 });
    try {
      const outcome = async (failure: Error) => {
        const { token } = await h.save(VALID);
        const send = () => h.post(`/api/v1/invoices/public/free/${token}/email`);
        setMailTransportForTests(async () => { throw failure; });
        assert.ok((await send()).status >= 500);
        setMailTransportForTests(async message => { h.outbox.push(message); return { delivered: true, provider: 'test', messageId: 'again' }; });
        return [(await send()).status, (await send()).status, h.outbox.splice(0).length];
      };
      assert.deepEqual(await outcome(new MailRejected('Resend', 422, 'bad sender')), [200, 409, 1], 'refused: sent on the next try, and only once');
      assert.deepEqual(await outcome(new MailRejected('Resend', 502, 'bad gateway')), [409, 409, 0], 'it may have gone out');
      assert.deepEqual(await outcome(new Error('timeout')), [409, 409, 0], 'it may have gone out');
    } finally { await h.close(); }
  });

  test('daily cap per recipient: the same address is refused after its limit while another address still sends', async () => {
    const h = await start({ recipientDaily: 2, globalDaily: 100 });
    try {
      const sameRecipient = { ...VALID, customerEmail: 'cap-recipient@acme.test' };
      const a = await h.save(sameRecipient);
      const b = await h.save(sameRecipient);
      const c = await h.save(sameRecipient);
      assert.equal((await h.post(`/api/v1/invoices/public/free/${a.token}/email`)).status, 200);
      assert.equal((await h.post(`/api/v1/invoices/public/free/${b.token}/email`)).status, 200);
      const refused = await h.post(`/api/v1/invoices/public/free/${c.token}/email`);
      assert.equal(refused.status, 429);
      assert.deepEqual(refused.json, { error: 'This invoice could not be emailed right now. Please try again later.' });
      assert.equal(h.outbox.length, 2, 'the third message to the capped recipient does not leave');
      const other = await h.save({ ...VALID, customerEmail: 'other-recipient@acme.test' });
      const otherRes = await h.post(`/api/v1/invoices/public/free/${other.token}/email`);
      assert.equal(otherRes.status, 200, otherRes.text);
      assert.equal(h.outbox.length, 3);
    } finally { await h.close(); }
  });

  test('daily global cap: every send is refused after the limit, with the same uniform error', async () => {
    const h = await start({ recipientDaily: 100, globalDaily: 2 });
    try {
      const first = await h.save({ ...VALID, customerEmail: 'global-one@acme.test' });
      const second = await h.save({ ...VALID, customerEmail: 'global-two@acme.test' });
      const third = await h.save({ ...VALID, customerEmail: 'global-three@acme.test' });
      assert.equal((await h.post(`/api/v1/invoices/public/free/${first.token}/email`)).status, 200);
      assert.equal((await h.post(`/api/v1/invoices/public/free/${second.token}/email`)).status, 200);
      const refused = await h.post(`/api/v1/invoices/public/free/${third.token}/email`);
      assert.equal(refused.status, 429);
      assert.deepEqual(refused.json, { error: 'This invoice could not be emailed right now. Please try again later.' });
      assert.equal(h.outbox.length, 2);
    } finally { await h.close(); }
  });

  test('fails closed when the cap store is unavailable: no email leaves and no claim is recorded', async () => {
    const unavailable = memoryDb();
    unavailable.runTransaction = async () => { throw new Error('simulated cap store outage'); };
    const h = await start({}, unavailable);
    try {
      const saved = await h.save(VALID);
      const refused = await h.post(`/api/v1/invoices/public/free/${saved.token}/email`);
      assert.equal(refused.status, 503);
      assert.deepEqual(refused.json, { error: 'Email sending is temporarily unavailable. Please try again later.' });
      assert.equal(h.outbox.length, 0, 'nothing is sent when the cap store fails');
      const stored = [...(h.db.tables.get(PUBLIC_FREE_INVOICE_COLLECTION) || new Map()).values()][0];
      assert.equal(stored.sendCount, 0, 'the token is not claimed when the cap check fails');
    } finally { await h.close(); }
  });
});

describe('both invoice entry points: main invoice PDF and email share the same stack', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  let server: Server;
  let base = '';
  const ws = `ws_pubfree_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 8)}`;
  const id = (name: string) => `${ws}_${name}`;
  const outbox: MailMessage[] = [];

  before(async () => {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    setMailTransportForTests(async message => { outbox.push(message); return { delivered: true, provider: 'test', messageId: `both-${outbox.length}` }; });
    const express = (await import('express')).default;
    const { getDb } = await import('../server/db/firestore');
    const { workspaceRouter } = await import('../server/routes/workspaceRoutes');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ uid: 'owner-1', name: 'Dana Design', currency: 'USD', timezone: 'UTC', members: ['owner-1'], roles: { 'owner-1': 'owner' } });
    await db.collection('customers').doc(id('c1')).set({ workspaceId: ws, name: 'Acme Ltd', email: 'billing@acme.test' });
    await db.collection('invoices').doc(id('inv')).set({
      workspaceId: ws, customerId: id('c1'), customerName: 'Acme Ltd', number: 'INV-2026-0007', amountCents: 33_930, lineSumCents: 29_000, taxAmountCents: 4_930, currency: 'USD',
      status: 'sent', date: '2026-11-16', dueDate: '2026-11-30', items: VALID.lines.map((l, i) => ({ id: `l${i}`, description: l.description, quantity: l.quantity, rateCents: l.rateCents, amountCents: Math.round(l.quantity * l.rateCents), accountId: '' })),
    });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: 'owner-1' }; next(); });
    app.use('/api/v1/invoices/public/free', createPublicFreeInvoiceRouter(() => db));
    app.use('/api/v1/workspaces', workspaceRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    setMailTransportForTests(null);
    server?.close();
    if (db) {
      for (const table of ['publicFreeInvoices', 'emailEvents', 'invoices', 'customers', 'workspaces']) {
        if (table === 'publicFreeInvoices') await db.pool.query('delete from public."publicFreeInvoices" where data->>\'lastEmailedTo\' = $1', ['billing@acme.test']).catch(() => undefined);
        else await db.pool.query(`delete from public."${table}" where workspace_id = $1`, [ws]).catch(() => undefined);
      }
      await db.pool.query('delete from public."rateLimitEntries" where workspace_id = $1', ['public-free-invoice']).catch(() => undefined);
      await db.terminate();
    }
  });

  test('public free invoice and a workspace invoice send the same template shape and both attach a PDF from generateDocumentPdf', async () => {
    const savedRes = await fetch(`${base}/api/v1/invoices/public/free`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1' }, body: JSON.stringify(VALID),
    });
    assert.equal(savedRes.status, 200, await savedRes.clone().text());
    const saved = await savedRes.json() as { token: string };
    const pubMail = await fetch(`${base}/api/v1/invoices/public/free/${saved.token}/email`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1' }, body: '{}' });
    assert.equal(pubMail.status, 200, await pubMail.clone().text());
    const mainMail = await fetch(`${base}/api/v1/workspaces/${ws}/emails/invoices/${id('inv')}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-LedgerFlow-Request': '1', 'x-test-uid': 'owner-1' }, body: '{}',
    });
    assert.equal(mainMail.status, 200, await mainMail.clone().text());
    assert.equal(outbox.length, 2);
    const [pub, main] = outbox;
    assert.equal(pub.to, 'billing@acme.test');
    assert.equal(main.to, 'billing@acme.test');
    assert.equal(pub.subject, main.subject, 'same shared invoice template subject');
    assert.match(String(pub.text), /Hello Acme Ltd/);
    assert.match(String(main.text), /Hello Acme Ltd/);
    for (const [label, mail] of [['public', pub], ['main', main]] as const) {
      const content = mail.attachments?.[0]?.content;
      assert.ok(Buffer.isBuffer(content), `${label} attaches a PDF`);
      assert.equal(content.subarray(0, 5).toString(), '%PDF-');
      assert.equal(mail.attachments?.[0]?.filename, 'invoice_INV-2026-0007.pdf');
      const text = pdfText(content);
      for (const expected of [/Dana Design/, /Acme Ltd/, /Logo design/, /Business cards/, /USD 339\.30/]) assert.match(text, expected, `${label} PDF prints ${expected}`);
    }
  });
});
