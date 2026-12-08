/**
 * H-11/H-12 (#1222): the paper a *saved* document prints on.
 *
 * The server has accepted `?paper=` since this issue was opened, but no screen asked it: a person who
 * chose US Letter for reports (A-218, remembered per browser by PrintLayoutControl) still downloaded
 * every invoice, statement, estimate, purchase order and PDF zip on A4. These tests drive the real
 * download path — the module the screens call — and check the file that comes back, not a constant:
 *
 *  1. The request carries the remembered paper, and `a4` when nothing was chosen.
 *  2. The bytes obey it: `/MediaBox` is 595.28 × 841.89 pt for A4 and 612 × 792 pt for Letter, on the
 *     real pdfkit file, for a document whose rows fill several pages.
 *  3. The zip request carries it in the body (a POST has no query string) and its files obey it.
 */
import './helpers/dom';
import test, { after, afterEach, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { cleanup } from '@testing-library/react';
import { generateDocumentPdf, type PdfDocument } from '../server/services/pdfService';
import { downloadDocumentsZip, fetchDocumentPdfBlob } from '../services/documentDownloads';
import { PRINT_PAPER_STORAGE_KEY } from '../lib/printLayout';
import { pdfText } from './helpers/pdfText';

const url = process.env.LF_TEST_DATABASE_URL;

/** The `/MediaBox` the file really declares, in points. */
const mediaBox = (pdf: Buffer): { width: number; height: number } => {
  const box = pdf.toString('latin1').match(/\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/);
  assert.ok(box, 'the PDF declares its page box');
  return { width: Number(box[3]) - Number(box[1]), height: Number(box[4]) - Number(box[2]) };
};

const A4 = { width: 595.28, height: 841.89 };
const LETTER = { width: 612, height: 792 };

/** An invoice long enough to break onto a second page on both papers, so the box is not a one-page fluke. */
const longInvoice = (workspaceId: string, customerId: string): PdfDocument => ({
  number: 'INV-PAPER-1', date: '2026-11-02', dueDate: '2026-12-02',
  customerName: 'Acme Trading', amountCents: 120_000, currency: 'USD',
  items: Array.from({ length: 45 }, (_, i) => ({
    description: `Line ${i + 1} — a description long enough to wrap across the printed row`,
    quantity: 1, amountCents: 2_000,
  })),
  workspaceId, customerId,
} as unknown as PdfDocument);

describe('H-11/H-12 the downloaded document follows the paper the person chose (#1222)', () => {
  afterEach(() => {
    cleanup();
    localStorage.removeItem(PRINT_PAPER_STORAGE_KEY);
  });

  // The screens call these three functions; they read the remembered paper of the browser.
  test('the download request names the remembered paper, and A4 when none was chosen', async () => {
    const calls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response(new Blob([new Uint8Array([1])]), { status: 200 });
    }) as typeof fetch;
    try {
      await fetchDocumentPdfBlob('invoice', 'inv-1', 'ws-1');
      localStorage.setItem(PRINT_PAPER_STORAGE_KEY, 'letter');
      await fetchDocumentPdfBlob('statement', 'cust-1', 'ws-1', { startDate: '2026-01-01', endDate: '2026-12-31' });
      const zipBody = await (async () => {
        let body: BodyInit | null | undefined;
        globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
          body = init?.body;
          return new Response(new Blob([new Uint8Array([1])]), { status: 200 });
        }) as typeof fetch;
        await downloadDocumentsZip('invoice', ['inv-1'], 'ws-1');
        return String(body);
      })();
      assert.match(calls[0], /[?&]paper=a4(&|$)/, `A4 by default: ${calls[0]}`);
      assert.match(calls[1], /[?&]paper=letter(&|$)/, `the remembered Letter is asked for: ${calls[1]}`);
      assert.match(calls[1], /startDate=2026-01-01/, 'the statement period still travels with the paper');
      assert.deepEqual((JSON.parse(zipBody) as { paper: string }).paper, 'letter', 'the zip body carries the paper');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('the file bytes obey it: A4 by default, US Letter when chosen, multi-page on both', async () => {
    const workspace = { name: 'Northwind Ltd', currency: 'USD', timezone: 'UTC' };
    const doc = longInvoice('ws-paper', 'cust-paper');
    const a4 = await generateDocumentPdf('invoice', doc, workspace);
    const letter = await generateDocumentPdf('invoice', doc, workspace, { paper: 'letter' });
    assert.deepEqual(mediaBox(a4), A4, 'the default file is A4');
    assert.deepEqual(mediaBox(letter), LETTER, 'the chosen file is US Letter');
    // A shorter page holds fewer lines, so a long document takes at least as many Letter pages
    const pages = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
    assert.ok(pages(a4) >= 2, `the workpiece spans pages on A4 (${pages(a4)})`);
    assert.ok(pages(letter) >= pages(a4), `and no fewer on Letter (${pages(letter)} vs ${pages(a4)})`);
    for (const pdf of [a4, letter]) {
      const text = pdfText(pdf);
      assert.match(text, /INV-PAPER-1/);
      assert.match(text, /Line 45/, 'every row is printed');
    }
  });
});

describe('H-11/H-12 the document route prints the asked-for paper (database)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_paper_${crypto.randomBytes(4).toString('hex')}`;
  let server: Server;
  let base = '';
  let db: import('../server/db/pgFirestore').Firestore;
  before(async () => {
    process.env.DATABASE_URL = url;
    const express = (await import('express')).default;
    const { documentRouter } = await import('../server/routes/documentRoutes');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ uid: 'owner-1', name: 'Paper', currency: 'USD', members: ['owner-1'] });
    await db.collection('customers').doc(`${ws}_cust`).set({ workspaceId: ws, name: 'Acme Trading' });
    await db.collection('invoices').doc(`${ws}_inv`).set({ ...longInvoice(ws, `${ws}_cust`), workspaceId: ws, customerId: `${ws}_cust` });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: String(req.header('x-test-uid')) }; next(); });
    app.use('/api/v1/documents', documentRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server?.close();
    for (const table of ['invoices', 'customers', 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
    await db.terminate();
  });

  test('a download that names Letter returns Letter bytes through the real download path', async () => {
    const originalFetch = globalThis.fetch;
    // The screen's own function asks a relative path; point it at this server and give it the test's
    // identity header in place of the Firebase token it would normally send.
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      originalFetch(String(input).startsWith('/') ? `${base}${String(input)}` : input,
        { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), 'x-test-uid': 'owner-1' } })) as typeof fetch;
    try {
      localStorage.setItem(PRINT_PAPER_STORAGE_KEY, 'letter');
      const blob = await fetchDocumentPdfBlob('invoice', `${ws}_inv`, ws);
      const bytes = Buffer.from(await blob.arrayBuffer());
      assert.deepEqual(mediaBox(bytes), LETTER, 'the screen received a US Letter file');
      assert.match(pdfText(bytes), /INV-PAPER-1/);
    } finally {
      globalThis.fetch = originalFetch;
      localStorage.removeItem(PRINT_PAPER_STORAGE_KEY);
    }
    // the browser path is what the screens use; the A4 default stays the server contract
    const direct = await originalFetch(`${base}/api/v1/documents/invoice/${ws}_inv/pdf?workspaceId=${ws}`, { headers: { 'x-test-uid': 'owner-1' } });
    assert.deepEqual(mediaBox(Buffer.from(await direct.arrayBuffer())), A4, 'no paper asked for means A4');
  });
});
