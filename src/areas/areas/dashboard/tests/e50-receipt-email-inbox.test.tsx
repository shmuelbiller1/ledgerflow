/**
 * E-50: Receipt e-mail inbox parser: PDF/image attachments to draft bills (staging).
 *
 * Hand-checked worked figures across EN + HE and USD (2 dec), ILS (2 dec), JPY (0 dec), KWD (3 dec):
 *   1. USD (2 dec): multipart .eml from "CloudHost Inc <billing@cloudhost.example>" with valid %PDF-1.4
 *      receipt ("Receipt #INV-8821", "Sales Tax: $13.50", "Total: $148.50") + malicious evil.html (<script>).
 *      -> Stages 1 PDF (14,850c gross, 1,350c tax, 13,500c net split), skips evil.html.
 *      -> Draft bill posts 0 GL entries; approving posts Dr Expense +13,500c, Dr Tax +1,350c, Cr A/P -14,850c.
 *   2. Hebrew / ILS (2 dec): RFC-2047 UTF-8 encoded Subject ("חשבונית מס קבלה מס' 4419") + quoted-printable
 *      body ("מע\"מ: ₪90.00", "סה\"כ לתשלום: ₪590.00") + valid PNG attachment.
 *      -> currency: 'ILS', amountCents: 59,000, taxAmountCents: 9,000, splits[0].amountCents: 50,000, number: '4419'.
 *   3. JPY (0 dec): "Total: ¥15,800", "Tax: ¥1,436" + JPEG attachment -> amountCents: 15,800, taxAmountCents: 1,436,
 *      net split: 14,364; approving posts Dr Expense +14,364, Dr Tax +1,436, Cr A/P -15,800.
 *   4. KWD (3 dec): "Total: KWD 42.375", "Tax: KWD 2.018" + WebP attachment -> amountCents: 42,375 fils,
 *      taxAmountCents: 2,018 fils, net split: 40,357 fils; approving posts Cr A/P -42,375.
 */
import './helpers/dom';
import assert from 'node:assert/strict';

process.env.SYSTEM_SALT ||= 'e50-test-salt-0123456789abcdef';

import { afterEach, describe, it } from 'node:test';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryDb, fakeRequest, owner, runnerDependencies, seedWorkspace } from './helpers/commandTestUtils';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { documentSaveCommand, documentSaveInput } from '../server/commands/attachments';
import { billCreateCommand, billUpdateCommand } from '../server/commands/documents';
import { buildEmailStagedDraftBill, parseReceiptEmail } from '../lib/receiptEmailParser';
import ReceiptEmailInboxModal from '../components/purchases/ReceiptEmailInboxModal';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';
import type { ChartAccount, Transaction, Vendor } from '../types';

const VALID_PNG_B64 = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde]),
  Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]),
]).toString('base64');

const VALID_JPEG_B64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9,
]).toString('base64');

const VALID_WEBP_B64 = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x14, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from('VP8 ', 'ascii'),
  Buffer.from([0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
]).toString('base64');

function makePdfBase64(textLiteral: string): string {
  const pdf = `%PDF-1.4\n1 0 obj << /Type /Page >> endobj\nstream\nBT (${textLiteral}) Tj ET\nendstream\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8').toString('base64');
}

function seedApBooks(db: MemoryDb, ws: string, currency: string) {
  Object.assign(db, { tablesExist: async () => true });
  seedWorkspace(db, ws, { currency, defaultCurrency: currency });
  const accounts: Array<Partial<ChartAccount> & { id: string; name: string; type: ChartAccount['type']; code: string }> = [
    { id: `${ws}_cash`, name: 'Cash & Cash Equivalents', type: 'asset', category: 'Cash & Cash Equivalents', code: '1000' },
    { id: `${ws}_ap`, name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' },
    { id: `${ws}_exp`, name: 'Operating Expense', type: 'expense', category: 'Expense', code: '6000' },
    { id: `${ws}_tax`, name: 'Input Tax Paid', type: 'asset', category: 'Taxes', code: '1300' },
  ];
  for (const acc of accounts) {
    db.seed(`chartAccounts/${acc.id}`, { workspaceId: ws, uid: owner.uid, balanceCents: 0, ...acc });
  }
  db.seed(`vendors/${ws}_v1`, { id: `${ws}_v1`, workspaceId: ws, uid: owner.uid, name: 'CloudHost Inc', email: 'billing@cloudhost.example' });
}

function accountBalance(txs: Transaction[], accountId: string): number {
  let sum = 0;
  for (const tx of txs) {
    if (tx.status === 'void' || tx.status === 'draft') continue;
    for (const line of tx.lines || []) {
      if (line.accountId === accountId) sum += line.amountCents;
    }
  }
  return sum;
}

describe('E-50: parseReceiptEmail & buildEmailStagedDraftBill (EN/HE, USD, ILS, JPY, KWD)', () => {
  afterEach(async () => {
    cleanup();
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  });

  it('parses multipart .eml PDF receipt ($148.50 incl. $13.50 tax), skips unsafe HTML attachment, and posts zero GL while draft', async () => {
    const ws = 'ws-e50-usd';
    const db = new MemoryDb();
    seedApBooks(db, ws, 'USD');
    const run = (definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown) =>
      runRegisteredCommand(fakeRequest(owner, input), { definition, workspaceId: ws, input }, runnerDependencies(db));

    const pdfB64 = makePdfBase64('CloudHost Inc - Receipt #INV-8821 - Sales Tax: $13.50 - Total: $148.50');
    const evilHtmlB64 = Buffer.from('<!doctype html><script>alert(1)</script>', 'utf8').toString('base64');

    const rawEml = [
      'From: "CloudHost Inc" <billing@cloudhost.example>',
      'To: receipts@books.example',
      'Subject: Your November CloudHost receipt',
      'Date: Thu, 12 Nov 2026 14:22:00 +0000',
      'Message-ID: <msg-8821@cloudhost.example>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="BOUND-E50"',
      '',
      '--BOUND-E50',
      'Content-Type: text/plain; charset="utf-8"',
      '',
      'Thank you for your business. Attached is your PDF receipt.',
      '--BOUND-E50',
      'Content-Type: application/pdf; name="receipt-8821.pdf"',
      'Content-Disposition: attachment; filename="receipt-8821.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      pdfB64,
      '--BOUND-E50',
      'Content-Type: text/html; name="evil.html"',
      'Content-Disposition: attachment; filename="evil.html"',
      'Content-Transfer-Encoding: base64',
      '',
      evilHtmlB64,
      '--BOUND-E50--',
    ].join('\r\n');

    const vendors: Vendor[] = [{
      id: `${ws}_v1`,
      uid: owner.uid,
      workspaceId: ws,
      name: 'CloudHost Inc',
      email: 'billing@cloudhost.example',
    } as Vendor];

    const parsed = parseReceiptEmail(rawEml, { vendors, defaultCurrency: 'USD', timezone: 'UTC' });
    assert.equal(parsed.fromName, 'CloudHost Inc');
    assert.equal(parsed.fromEmail, 'billing@cloudhost.example');
    assert.equal(parsed.sentDate, '2026-11-12');
    assert.equal(parsed.attachments.length, 1);
    assert.equal(parsed.skippedAttachments.length, 1);
    assert.equal(parsed.skippedAttachments[0].filename, 'evil.html');

    const item = parsed.attachments[0];
    assert.equal(item.filename, 'receipt-8821.pdf');
    assert.equal(item.mimeType, 'application/pdf');
    assert.equal(item.matchedVendorId, `${ws}_v1`);
    assert.equal(item.currency, 'USD');
    assert.equal(item.amountCents, 14_850);
    assert.equal(item.taxAmountCents, 1_350);
    assert.equal(item.documentNumber, 'INV-8821');

    // Save attachment via real document.save command (storedFileCheck verifies %PDF- signature)
    const docRes = await run(documentSaveCommand, {
      name: item.filename,
      fileUrl: item.dataUrl,
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      tags: ['Receipt', 'Email Inbox'],
      source: 'email-inbox',
      ...(item.ocrText ? { ocrText: item.ocrText } : {}),
    });
    assert.equal(docRes.ok, true);
    if (!docRes.ok) return;

    const draftBill = buildEmailStagedDraftBill({
      vendorId: `${ws}_v1`,
      vendorName: 'CloudHost Inc',
      amountCents: item.amountCents,
      taxAmountCents: item.taxAmountCents,
      currency: item.currency,
      date: parsed.sentDate || '2026-11-12',
      documentNumber: item.documentNumber,
      receiptDocId: (docRes.data as { id: string }).id,
      emailFrom: parsed.fromEmail,
      emailSubject: parsed.subject,
      emailMessageId: parsed.messageId,
    });
    assert.equal(draftBill.status, 'draft');
    assert.equal(draftBill.amountCents, 14_850);
    assert.equal(draftBill.taxAmountCents, 1_350);
    assert.equal(draftBill.splits[0].amountCents, 13_500);

    const createRes = await run(billCreateCommand, { bill: { ...draftBill, id: `${ws}_b1` } });
    assert.equal(createRes.ok, true);
    assert.equal(db.entries('transactions').length, 0, 'staged draft bill posts zero GL entries');

    // Approving the staged draft bill posts exact expense + input tax + A/P
    const approveRes = await run(billUpdateCommand, { id: `${ws}_b1`, data: { status: 'unpaid' } });
    assert.equal(approveRes.ok, true);
    const txs = db.entries('transactions').map(e => e.data as unknown as Transaction);
    assert.equal(accountBalance(txs, `${ws}_exp`), 13_500);
    assert.equal(accountBalance(txs, `${ws}_tax`), 1_350);
    assert.equal(accountBalance(txs, `${ws}_ap`), -14_850);
  });

  it('parses Hebrew RFC-2047 + quoted-printable ILS receipt (₪590.00 incl. ₪90.00 מע"מ) and JPY (0-dec) / KWD (3-dec) minor units', async () => {
    // 1. Hebrew ILS
    const heSubject = `=?UTF-8?B?${Buffer.from("חשבונית מס קבלה מס' 4419", 'utf8').toString('base64')}?=`;
    const heFrom = `=?UTF-8?B?${Buffer.from('בזק עסקים בע"מ', 'utf8').toString('base64')}?= <invoices@bezeq-biz.co.il>`;
    const heBodyBytes = Buffer.from('שלום רב,\nמצורפת חשבונית מס קבלה מס\' 4419\nמע"מ: ₪90.00\nסה"כ לתשלום: ₪590.00\n', 'utf8');
    const qpBody = [...heBodyBytes].map(b => (b === 0x0a ? '\r\n' : `=${b.toString(16).toUpperCase().padStart(2, '0')}`)).join('');

    const heEml = [
      `From: ${heFrom}`,
      `Subject: ${heSubject}`,
      'Date: 2026-11-14',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="BOUND-HE"',
      '',
      '--BOUND-HE',
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      qpBody,
      '--BOUND-HE',
      'Content-Type: image/png; name="kabala-4419.png"',
      'Content-Disposition: attachment; filename="kabala-4419.png"',
      'Content-Transfer-Encoding: base64',
      '',
      VALID_PNG_B64,
      '--BOUND-HE--',
    ].join('\r\n');

    const heParsed = parseReceiptEmail(heEml, { vendors: [], defaultCurrency: 'USD' });
    assert.equal(heParsed.fromName, 'בזק עסקים בע"מ');
    assert.equal(heParsed.attachments.length, 1);
    const heAtt = heParsed.attachments[0];
    assert.equal(heAtt.currency, 'ILS');
    assert.equal(heAtt.amountCents, 59_000);
    assert.equal(heAtt.taxAmountCents, 9_000);
    assert.equal(heAtt.documentNumber, '4419');

    const heBill = buildEmailStagedDraftBill({
      vendorId: 'v-he',
      vendorName: heParsed.fromName,
      amountCents: heAtt.amountCents,
      taxAmountCents: heAtt.taxAmountCents,
      currency: heAtt.currency,
      date: heParsed.sentDate || '2026-11-14',
      documentNumber: heAtt.documentNumber,
      receiptDocId: 'doc-he',
    });
    assert.equal(heBill.splits[0].amountCents, 50_000);

    // 2. JPY (0 decimals: ¥15,800 incl. ¥1,436 tax -> net ¥14,364)
    const jpyEml = [
      'From: Tokyo Rail Co <receipts@tokyorail.jp>',
      'Subject: Receipt #JR-901',
      'Date: 2026-11-15',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="B-JPY"',
      '',
      '--B-JPY',
      'Content-Type: text/plain; charset="utf-8"',
      '',
      'Tax: ¥1,436\nTotal: ¥15,800',
      '--B-JPY',
      'Content-Type: image/jpeg; name="jr-901.jpg"',
      'Content-Disposition: attachment; filename="jr-901.jpg"',
      'Content-Transfer-Encoding: base64',
      '',
      VALID_JPEG_B64,
      '--B-JPY--',
    ].join('\r\n');

    const jpyParsed = parseReceiptEmail(jpyEml, { vendors: [], defaultCurrency: 'JPY' });
    assert.equal(jpyParsed.attachments[0].currency, 'JPY');
    assert.equal(jpyParsed.attachments[0].amountCents, 15_800);
    assert.equal(jpyParsed.attachments[0].taxAmountCents, 1_436);

    const wsJpy = 'ws-e50-jpy';
    const dbJpy = new MemoryDb();
    seedApBooks(dbJpy, wsJpy, 'JPY');
    const runJpy = (definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown) =>
      runRegisteredCommand(fakeRequest(owner, input), { definition, workspaceId: wsJpy, input }, runnerDependencies(dbJpy));
    const jpyDraft = buildEmailStagedDraftBill({
      vendorId: `${wsJpy}_v1`,
      vendorName: 'Tokyo Rail Co',
      amountCents: 15_800,
      taxAmountCents: 1_436,
      currency: 'JPY',
      date: '2026-11-15',
      receiptDocId: 'doc-jpy',
    });
    await runJpy(billCreateCommand, { bill: { ...jpyDraft, id: `${wsJpy}_b1`, status: 'unpaid' } });
    const jpyTxs = dbJpy.entries('transactions').map(e => e.data as unknown as Transaction);
    assert.equal(accountBalance(jpyTxs, `${wsJpy}_exp`), 14_364);
    assert.equal(accountBalance(jpyTxs, `${wsJpy}_tax`), 1_436);
    assert.equal(accountBalance(jpyTxs, `${wsJpy}_ap`), -15_800);

    // 3. KWD (3 decimals: KWD 42.375 incl. KWD 2.018 tax -> net 40,357 fils)
    const kwdEml = [
      'From: Gulf Telecom <billing@gulftel.kw>',
      'Subject: Invoice #KW-302',
      'Date: 2026-11-16',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="B-KWD"',
      '',
      '--B-KWD',
      'Content-Type: text/plain; charset="utf-8"',
      '',
      'Tax: KWD 2.018\nTotal: KWD 42.375',
      '--B-KWD',
      'Content-Type: image/webp; name="kw-302.webp"',
      'Content-Disposition: attachment; filename="kw-302.webp"',
      'Content-Transfer-Encoding: base64',
      '',
      VALID_WEBP_B64,
      '--B-KWD--',
    ].join('\r\n');

    const kwdParsed = parseReceiptEmail(kwdEml, { vendors: [], defaultCurrency: 'KWD' });
    assert.equal(kwdParsed.attachments[0].currency, 'KWD');
    assert.equal(kwdParsed.attachments[0].amountCents, 42_375);
    assert.equal(kwdParsed.attachments[0].taxAmountCents, 2_018);

    const wsKwd = 'ws-e50-kwd';
    const dbKwd = new MemoryDb();
    seedApBooks(dbKwd, wsKwd, 'KWD');
    const runKwd = (definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown) =>
      runRegisteredCommand(fakeRequest(owner, input), { definition, workspaceId: wsKwd, input }, runnerDependencies(dbKwd));
    const kwdDraft = buildEmailStagedDraftBill({
      vendorId: `${wsKwd}_v1`,
      vendorName: 'Gulf Telecom',
      amountCents: 42_375,
      taxAmountCents: 2_018,
      currency: 'KWD',
      date: '2026-11-16',
      receiptDocId: 'doc-kwd',
    });
    await runKwd(billCreateCommand, { bill: { ...kwdDraft, id: `${wsKwd}_b1`, status: 'unpaid' } });
    const kwdTxs = dbKwd.entries('transactions').map(e => e.data as unknown as Transaction);
    assert.equal(accountBalance(kwdTxs, `${wsKwd}_exp`), 40_357);
    assert.equal(accountBalance(kwdTxs, `${wsKwd}_tax`), 2_018);
    assert.equal(accountBalance(kwdTxs, `${wsKwd}_ap`), -42_375);
  });

  it('stages attachments in ReceiptEmailInboxModal through one atomic bill.create with its receipt', async () => {
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('vendors', 'bills');
    useLedgerStore.setState({
      vendors: [{ id: 'v-cloud', name: 'CloudHost Inc', email: 'billing@cloudhost.example' } as Vendor],
      bills: [],
    });

    const writes: Array<{ command: string; input: Record<string, unknown> }> = [];
    let docCounter = 0;
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const command = String(url).split('/').at(-1) ?? '';
      if (!['document.save', 'bill.create'].includes(command)) {
        return Response.json({ status: 'success', data: {} });
      }
      const body = JSON.parse(String(init?.body || '{}')) as { workspaceId: string; input: Record<string, unknown> };
      if (command === 'document.save') {
        assert.equal(documentSaveInput.safeParse(body.input).success, true, 'document.save schema passes');
      }
      writes.push({ command, input: body.input });
      if (command === 'document.save') {
        const id = typeof body.input.id === 'string' ? body.input.id : `doc-saved-${++docCounter}`;
        return Response.json({ status: 'success', data: { id, created: !body.input.id } });
      }
      return Response.json({ status: 'success', data: { documentId: 'email-bill-1', transactions: [] } });
    }) as typeof fetch;

    const rawEml = [
      'From: CloudHost Inc <billing@cloudhost.example>',
      'Subject: Receipt #CH-55',
      'Date: 2026-11-20',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="UI-BOUND"',
      '',
      '--UI-BOUND',
      'Content-Type: text/plain; charset="utf-8"',
      '',
      'Total: $75.00',
      '--UI-BOUND',
      'Content-Type: image/png; name="ch-55.png"',
      'Content-Disposition: attachment; filename="ch-55.png"',
      'Content-Transfer-Encoding: base64',
      '',
      VALID_PNG_B64,
      '--UI-BOUND--',
    ].join('\r\n');

    let closed = 0;
    render(<ReceiptEmailInboxModal isOpen onClose={() => { closed++; }} />);

    fireEvent.change(screen.getByLabelText(/Paste raw e-mail \(\.eml\)/i), { target: { value: rawEml } });
    fireEvent.click(screen.getByRole('button', { name: /Parse e-mail/i }));

    assert.ok(screen.getByText('ch-55.png'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Stage 1 draft bill/i }));
    });

    await waitFor(() => assert.equal(closed, 1));
    assert.deepEqual(writes.map(w => w.command), ['bill.create']);
    const savedBill = writes[0].input.bill as Record<string, unknown>;
    assert.equal(savedBill.status, 'draft');
    assert.equal(savedBill.vendorId, 'v-cloud');
    assert.equal(savedBill.amountCents, 7_500);
    assert.equal((writes[0].input.emailReceipt as Record<string, unknown>).name, 'ch-55.png');
  });
});


describe('E-50 review regressions: text extraction and document-local amounts', () => {
  function email(body: string, options: { html?: boolean; images?: number; inlineLogo?: boolean; pdf?: string; book?: string } = {}) {
    const parts = [
      'From: Receipts <receipts@example.test>', 'Subject: Your receipt',
      'Content-Type: multipart/mixed; boundary="review"', '', '--review',
      `Content-Type: text/${options.html ? 'html' : 'plain'}; charset=utf-8`, '', body,
    ];
    const attach = (type: string, filename: string, content: string, disposition = 'attachment') => {
      parts.push('--review', `Content-Type: ${type}; name="${filename}"`,
        `Content-Disposition: ${disposition}; filename="${filename}"`, 'Content-Transfer-Encoding: base64', '', content);
    };
    if (options.pdf) attach('application/pdf', 'receipt.pdf', makePdfBase64(options.pdf));
    else for (let i = 0; i < (options.images ?? 1); i++) attach('image/png', `receipt-${i}.png`, VALID_PNG_B64);
    if (options.inlineLogo) attach('image/png', 'logo.png', VALID_PNG_B64, 'inline');
    parts.push('--review--');
    return parseReceiptEmail(parts.join('\r\n'), { defaultCurrency: options.book ?? 'USD' });
  }

  it('drops script/style blocks with whitespace endings, quoted > attributes and case variants', () => {
    const parsed = email('<p>Grand Total: $110.00</p><SCRIPT data-x=">">Total: $900</sCrIpT >' +
      '<style media="screen">Tax: $800</style\n><p>Tax: $10.00</p>', { html: true });
    assert.equal(parsed.bodyText.includes('$900'), false);
    assert.equal(parsed.bodyText.includes('$800'), false);
    assert.equal(parsed.attachments[0].amountCents, 11000);
    assert.equal(parsed.attachments[0].taxAmountCents, 1000);
  });

  it('discards unclosed raw-text blocks and comments rather than treating code as financial evidence', () => {
    for (const tail of ['<script>Total: $999', '<style>Tax: $999', '<!-- Total: $999']) {
      const parsed = email('<p>Grand Total: $110.00</p>' + tail, { html: true });
      assert.equal(parsed.bodyText.includes('$999'), false);
      assert.equal(parsed.attachments[0].amountCents, 11000);
    }
  });

  it('does not interpret Subtotal as Total or VAT percentages as amounts; explicit gross takes priority', () => {
    const parsed = email('Subtotal: $100.00\nVAT 20%\nTax: $10.00\nGrand Total: $110.00');
    assert.equal(parsed.attachments[0].amountCents, 11000);
    // A percentage-only VAT label must not overshadow a real tax amount later in the text.
    assert.equal(parsed.attachments[0].taxAmountCents, 1000);
    assert.equal(email('Subtotal: $100.00\nVAT 20%').attachments[0].amountCents, 0);
  });

  it('keeps exact JPY/KWD gross values and ignores percentage-only tax', () => {
    for (const [body, currency, total] of [
      ['Subtotal: JPY 1000\nVAT 20%\nGrand Total: JPY 1100', 'JPY', 1100],
      ['Subtotal: KWD 10.000\nVAT 20%\nGrand Total: KWD 11.000', 'KWD', 11000],
    ] as const) {
      const row = email(body).attachments[0];
      assert.equal(row.currency, currency);
      assert.equal(row.amountCents, total);
      assert.equal(row.taxAmountCents, 0);
    }
  });

  it('does not distribute an email-wide amount/reference to several attachments, or include inline logos', () => {
    const parsed = email('Receipt #ABC-42\nGrand Total: $110.00', { images: 2, inlineLogo: true });
    assert.equal(parsed.attachments.length, 2);
    for (const row of parsed.attachments) {
      assert.equal(row.amountCents, 0);
      assert.equal(row.documentNumber, undefined);
    }
    assert.ok(parsed.skippedAttachments.some(row => row.filename === 'logo.png'));
  });

  it('handles long malformed headers and amount separators without scanning suffixes repeatedly', () => {
    const header = `From: ${'x'.repeat(50000)}\r\nContent-Type: text/plain\r\n\r\nNo receipt`;
    assert.equal(parseReceiptEmail(header, { defaultCurrency: 'JPY' }).fromEmail, '');
    const parsed = email(`VAT${' '.repeat(50000)}20%\nGrand Total: KWD 11.000`);
    assert.equal(parsed.attachments[0].amountCents, 11000);
    assert.equal(parsed.attachments[0].taxAmountCents, 0);
  });

  it('G3 (#1237): CA$ / A$ / NZ$ receipts keep their own currency and amount, never USD 0', () => {
    for (const [body, currency, total] of [
      ['Grand Total: CA$ 45.20', 'CAD', 4520],
      ['Total: C$45.20', 'CAD', 4520],
      ['Amount charged: A$19.99', 'AUD', 1999],
      ['Total: AU$ 19.99', 'AUD', 1999],
      ['Total: NZ$ 12.00', 'NZD', 1200],
      ['Total: US$ 7.50', 'USD', 750],
      ['Total: CHF 30.00', 'CHF', 3000],
    ] as const) {
      const row = email(body).attachments[0];
      assert.equal(row.currency, currency, body);
      assert.equal(row.amountCents, total, body);
    }
  });

  it('G3 (#1237): a bare "$" is the book\'s own dollar in a dollar book, and USD elsewhere', () => {
    assert.equal(email('Total: $12.00', { book: 'CAD' }).attachments[0].currency, 'CAD');
    assert.equal(email('Total: $12.00', { book: 'AUD' }).attachments[0].currency, 'AUD');
    assert.equal(email('Total: $12.00', { book: 'USD' }).attachments[0].currency, 'USD');
    assert.equal(email('Total: $12.00', { book: 'ILS' }).attachments[0].currency, 'USD');
    assert.equal(email('Total: 12.00', { book: 'CAD' }).attachments[0].currency, 'CAD');
  });

  it('review on #1428: a code counts only in capitals, a foreign tax line is passed over, and a grouped figure that goes on is not money', () => {
    const cad = email('Total: 12.00 Cad design services').attachments[0];
    assert.deepEqual([cad.currency, cad.amountCents], ['USD', 1200]);
    const cadCaps = email('Total: 12.00 CAD').attachments[0];
    assert.deepEqual([cadCaps.currency, cadCaps.amountCents], ['CAD', 1200]);
    // the same for the codes looked for anywhere in the text: "Eur design" is not euros
    for (const word of ['Eur', 'eur', 'Gbp', 'jpy', 'Kwd', 'nis', 'Ils'])
      assert.equal(email(`Total: 12.00 ${word} design services`).attachments[0].currency, 'USD', word);
    assert.equal(email('Total: 12.00 EUR').attachments[0].currency, 'EUR');
    // the first tax line is in francs; the receipt's own tax in dollars follows it
    const tax = email('Tax: CHF 1.00\nTax: USD 2.00\nGrand Total: USD 20.00').attachments[0];
    assert.deepEqual([tax.currency, tax.amountCents, tax.taxAmountCents], ['USD', 2000, 200]);
    assert.equal(email('Tax: CHF 1.00\nGrand Total: USD 20.00').attachments[0].taxAmountCents, 0);
    // "EUR 1.234 567" and "EUR 1.234 x 2" are not 1,234 euros; "EUR 1.234" alone is
    assert.equal(email('Total: EUR 1.234 567').attachments[0].amountCents, 0);
    assert.equal(email('Total: EUR 1.234 x 2').attachments[0].amountCents, 0);
    assert.equal(email('Total: EUR 1.234').attachments[0].amountCents, 123400);
  });

  it('owner review on #1428: a currency code on the next line does not name the total', () => {
    for (const nl of ['\n', '\r\n']) {
      const two = email(`Grand Total: $100.00${nl}USD equivalent: $72.00`, { book: 'CAD' }).attachments[0];
      assert.deepEqual([two.currency, two.amountCents], ['CAD', 10000]);
    }
    const same = email('Grand Total: $100.00 USD', { book: 'CAD' }).attachments[0];
    assert.deepEqual([same.currency, same.amountCents], ['USD', 10000]);
  });

  it('G3 (#1237): European totals are read as written, not as 0', () => {
    for (const [body, total, tax] of [
      ['MwSt/VAT: 2,00 €\nTotal: 12,50 €', 1250, 200],
      ['VAT: 197,11 €\nGrand Total: 1.234,56 €', 123456, 19711],
      ['Total: 1.234 €', 123400, 0],
      ['Total: EUR 1.234.567,89', 123456789, 0],
    ] as const) {
      const row = email(body).attachments[0];
      assert.equal(row.currency, 'EUR', body);
      assert.equal(row.amountCents, total, body);
      assert.equal(row.taxAmountCents, tax, body);
    }
    // Three-decimal books keep the point as a decimal, and US thousands still read as before.
    assert.equal(email('Grand Total: KWD 1.234').attachments[0].amountCents, 1234);
    assert.equal(email('Grand Total: $1,234.50').attachments[0].amountCents, 123450);
    assert.equal(email('Grand Total: $1,234').attachments[0].amountCents, 123400);
    // A sentence full stop after the amount is not part of it.
    assert.equal(email('Your total: $12.50.').attachments[0].amountCents, 1250);
  });

  it('G3 audit: the total keeps the currency printed beside it, not a converted figure or a word', () => {
    for (const [body, book, currency, total] of [
      ['Total: CA$ 20.00 (US$ 14.60)', 'CAD', 'CAD', 2000],
      ['Total: CAD 100.00 (approx. USD 73.00)', 'USD', 'CAD', 10000],
      ['CAD design services\nTotal: $500.00', 'USD', 'USD', 50000],
      ['Total: $500.00\nAll prices in Canadian dollars', 'USD', 'USD', 50000],
      ['Total: 49,90 BRL', 'USD', 'BRL', 4990],
      ['Total: R$ 49,90', 'BRL', 'BRL', 4990],
      ['Total: NT$ 300', 'TWD', 'TWD', 30000],
    ] as const) {
      const row = email(body, { book }).attachments[0];
      assert.equal(row.currency, currency, body);
      assert.equal(row.amountCents, total, body);
    }
  });

  it('G3 audit: quantities, dates, phone numbers and space-grouped figures are not read as the total', () => {
    for (const body of [
      'Total: 12.345 L', 'Total: 3.500 kg', 'Price $3.459/gal Total: $1.234/gal', 'Total 2 items',
      'Total 555-1234', 'Total 12/05/2026', 'Total: 1.5 kg', 'Total: SEK 1 234,56',
    ]) {
      assert.equal(email(body).attachments[0].amountCents, 0, body);
    }
    // A point between thousands is read only where receipts write it that way.
    assert.equal(email('Total: $1.234').attachments[0].amountCents, 0);
    assert.equal(email('Total: 12.345', { book: 'USD' }).attachments[0].amountCents, 0);
    assert.equal(email('Total: 1.234 €').attachments[0].amountCents, 123400);
    assert.equal(email("Total: CHF 1'234.50").attachments[0].amountCents, 123450);
    assert.equal(email('Total 2 items $25.00\nGrand Total: $25.00').attachments[0].amountCents, 2500);
  });

  it('G3 recheck: "$12.00 USD" is named by its code; subtotals, counts and addresses are not the tax or total', () => {
    for (const [body, book, currency, total, tax] of [
      ['Total: $12.00 USD', 'CAD', 'USD', 1200, 0],
      ['Amount charged: $49.00 USD', 'AUD', 'USD', 4900, 0],
      ['Grand Total: $1,234.56 CAD', 'USD', 'CAD', 123456, 0],
      ['Total: 12.00 $ CAD', 'USD', 'CAD', 1200, 0],
      ['Total: CA$ 12.00 USD', 'USD', 'CAD', 1200, 0],
      ['סה"כ ללא מע"מ 100.00 מע"מ 18.00 סה"כ כולל מע"מ 118.00', 'ILS', 'ILS', 11800, 1800],
      ['סה"כ חייב במע"מ: 100.00\nמע"מ: 18.00\nסה"כ לתשלום: 118.00', 'ILS', 'ILS', 11800, 1800],
      ['Total excl. VAT: 100.00\nVAT: 20.00\nGrand Total: 120.00', 'EUR', 'EUR', 12000, 2000],
      ['Tax total: 8.00\nTotal: 108.00', 'USD', 'USD', 10800, 800],
      ['Tax ID: 12-3456789\nTotal: $40.00', 'USD', 'USD', 4000, 0],
      ['Total: $9.99/month', 'USD', 'USD', 999, 0],
      ['Grand Total: $110.00 123 Main St', 'USD', 'USD', 11000, 0],
    ] as const) {
      const row = email(body, { book }).attachments[0];
      assert.equal(row.currency, currency, body);
      assert.equal(row.amountCents, total, body);
      assert.equal(row.taxAmountCents, tax, body);
    }
    for (const body of ['Total 2 bags', 'Total 3 tickets', 'Total: 2 x $12.00', 'סה"כ 3 מוצרים', "Total: 12'34"]) {
      assert.equal(email(body).attachments[0].amountCents, 0, body);
    }
  });

  it('G3 second recheck: whole space-grouped amounts, pre-tax totals, addresses and per-unit notes', () => {
    for (const [body, book] of [
      ['Total: 1 234 EUR', 'EUR'], ['Total: 1 234 kr', 'SEK'], ['Total: 1 234 SEK', 'USD'], ['Total: 12 345 CHF', 'CHF'],
      ['Amount due: 2 500 EUR', 'EUR'], ['סה"כ לתשלום: 1 234 ש"ח', 'ILS'], ['Total: 12 345 items', 'USD'], ['Total: 1 234 Thank you', 'USD'],
    ] as const) {
      assert.equal(email(body, { book }).attachments[0].amountCents, 0, body);
    }
    for (const [body, book, total, tax] of [
      ['Pre-tax total: 100.00\nTax: 8.00\nTotal: 108.00', 'USD', 10800, 800],
      ['Total ex VAT: £100.00\nVAT: £20.00\nGrand Total: £120.00', 'GBP', 12000, 2000],
      ['Discount total: 20.00 Total: 100.00', 'USD', 10000, 0],
      ['רחוב הרצל 5 תל אביב\nמע"מ: 17.00\nסה"כ לתשלום: 117.00', 'ILS', 11700, 1700],
      ['Prices include VAT\nTotal: £12.00', 'GBP', 1200, 0],
      ['GST\nTotal: $10.50', 'AUD', 1050, 0],
      ['Total: $12.00 x 2', 'USD', 1200, 0],
      ['Total: $12.00 / ticket', 'USD', 1200, 0],
      ['Total: 12.00 X-ray dept', 'USD', 1200, 0],
    ] as const) {
      const row = email(body, { book }).attachments[0];
      assert.equal(row.amountCents, total, body);
      assert.equal(row.taxAmountCents, tax, body);
    }
  });

  it('prefers embedded receipt evidence over conflicting email totals and references', () => {
    const parsed = email('Receipt #WRONG-99\nGrand Total: $999.00', {
      pdf: 'Receipt #RIGHT-42 - Tax: $10.00 - Grand Total: $110.00',
    });
    assert.equal(parsed.attachments[0].amountCents, 11000);
    assert.equal(parsed.attachments[0].documentNumber, 'RIGHT-42');
  });
});


it('OPEN-3117: the same email receipt attachment gets a workspace-scoped bill id', async () => {
  const db = new MemoryDb();
  const workspaces = ['email-scope-a', 'email-scope-b'];
  for (const ws of workspaces) seedApBooks(db, ws, 'USD');
  const results = await Promise.all(workspaces.map((ws, index) => {
    const input = {
      bill: buildEmailStagedDraftBill({ vendorId: `${ws}_v1`, vendorName: 'CloudHost Inc', currency: 'USD',
        amountCents: 12_500, taxAmountCents: 0, date: '2026-11-20', receiptDocId: '' }),
      emailReceipt: { name: 'receipt.png', mimeType: 'image/png', sizeBytes: 24,
        fileUrl: `data:image/png;base64,${VALID_PNG_B64}`, messageId: '<same-message@example.test>' },
    };
    return runRegisteredCommand(fakeRequest(owner, input, `email-scope-${index}`),
      { definition: billCreateCommand, workspaceId: ws, input }, runnerDependencies(db));
  }));
  assert.ok(results.every(result => result.ok), 'both workspaces may import the same message and attachment');
  const bills = db.entries('bills');
  const receipts = db.entries('documents');
  assert.equal(bills.length, 2);
  assert.equal(receipts.length, 2);
  assert.notEqual(bills[0].id, bills[1].id, 'deterministic ids include the workspace scope');
  for (const ws of workspaces) {
    const bill = bills.find(row => row.data.workspaceId === ws)!;
    const receipt = receipts.find(row => row.data.workspaceId === ws)!;
    assert.equal(receipt.data.linkedId, bill.id);
    assert.equal((bill.data.metadata as Record<string, unknown>).receiptDocId, receipt.id);
  }
});

it('atomic receipt staging rolls back every row on commit refusal, and replays after lost acknowledgement', async () => {
  for (const [currency, amountCents] of [['JPY', 1100], ['KWD', 11000]] as const) {
    const db = new MemoryDb();
    const ws = `atomic-receipt-${currency}`;
    seedApBooks(db, ws, currency);
    const input = {
      bill: buildEmailStagedDraftBill({ vendorId: `${ws}_v1`, vendorName: 'CloudHost Inc', currency,
        amountCents, taxAmountCents: 0, date: '2026-11-20', receiptDocId: '' }),
      emailReceipt: { name: 'receipt.png', mimeType: 'image/png', sizeBytes: 24,
        fileUrl: `data:image/png;base64,${VALID_PNG_B64}`, messageId: '<atomic@example.test>' },
    };
    const original = db.runTransaction.bind(db);
    let failCommit = true;
    db.runTransaction = handler => original(async tx => {
      const result = await handler(tx);
      if (failCommit) throw new Error('Injected failure before atomic commit');
      return result;
    });
    const run = (key: string) => runRegisteredCommand(fakeRequest(owner, input, key),
      { definition: billCreateCommand, workspaceId: ws, input }, runnerDependencies(db));
    const refused = await run('atomic-receipt');
    assert.equal(refused.ok, false);
    assert.equal(db.entries('documents').length, 0);
    assert.equal(db.entries('bills').length, 0);
    assert.equal(db.entries('idempotencyKeys').length, 0);
    failCommit = false;
    const saved = await run('atomic-receipt');
    assert.equal(saved.ok, true);
    const replay = await run('atomic-receipt');
    assert.equal(replay.ok, true);
    assert.equal(replay.ok && replay.replayed, true);
    assert.equal(db.entries('bills').length, 1);
    assert.equal(db.entries('documents').length, 1);
    const bill = db.entries('bills')[0];
    const receipt = db.entries('documents')[0];
    assert.equal(receipt.data.linkedId, bill.id);
    assert.equal((bill.data.metadata as Record<string, unknown>).receiptDocId, receipt.id);
    assert.equal(bill.data.amountCents, amountCents);
    assert.equal(db.entries('transactions').length, 0);
    // Even a different retry key cannot create a second bill for the same source attachment.
    assert.equal((await run('different-import-key')).ok, false);
    assert.equal(db.entries('bills').length, 1);
  }
});

it('E-50 email header date is interpreted on the workspace calendar, not host UTC', () => {
  const eml = [
    'From: Vendor <billing@example.test>',
    'Date: Tue, 17 Nov 2026 00:30:00 +0000',
    'Subject: Receipt',
    'Content-Type: text/plain; charset=utf-8', '', 'Thank you',
  ].join('\r\n');
  assert.equal(parseReceiptEmail(eml, { defaultCurrency: 'USD', timezone: 'UTC' }).sentDate, '2026-11-17');
  assert.equal(parseReceiptEmail(eml, { defaultCurrency: 'USD', timezone: 'America/Los_Angeles' }).sentDate, '2026-11-16');
});
