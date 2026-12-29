import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import PDFDocument from 'pdfkit';
import {
  PDFArray, PDFDict, PDFDocument as PdfLibDocument, PDFHexString, PDFName,
} from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createCanvas } from '@napi-rs/canvas';
import { assertStorableFile, assertStorableUpload, StoredFileRefused } from '../server/services/storedFileCheck';
import { cleanPdfBytes, PdfCleanError, PDF_CLEAN_LIMITS } from '../areas/platform/server/storedFilePdfClean';
import { assertPdfSafe } from '../areas/platform/server/storedFilePdf';
import { documentSaveCommand } from '../server/commands/attachments';
import { billCreateCommand } from '../server/commands/documents';
import { receiveVendorUpload } from '../server/services/vendorUploadService';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedBooks, seedWorkspace } from './helpers/commandTestUtils';
import { buildEmailStagedDraftBill } from '../lib/receiptEmailParser';

const dataUrl = (bytes: Buffer) => `data:application/pdf;base64,${bytes.toString('base64')}`;

function basePage(): Promise<Buffer> {
  return new Promise(resolve => {
    const doc = new PDFDocument({ size: [420, 260], margin: 24 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.fontSize(24).fillColor('#111111').text('Invoice 1042', 32, 36);
    doc.fontSize(12).fillColor('#444444').text('Paid to: North Wind Ltd', 32, 72);
    doc.rect(32, 110, 160, 54).fill('#2b6cb0');
    doc.circle(300, 150, 34).fill('#c05621');
    doc.end();
  });
}

async function renderPage(bytes: Buffer | Uint8Array): Promise<Uint8ClampedArray> {
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(bytes), disableFontFace: true, verbosity: 0,
  }).promise;
  const page = await doc.getPage(1);
  const viewport = page.getViewport({ scale: 1 });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const ctx = canvas.getContext('2d');
  await page.render({ canvasContext: ctx as never, viewport, canvas: canvas as never }).promise;
  return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
}

type ActiveKind = 'script' | 'launch' | 'form' | 'hidden' | 'all' | 'xml' | 'signed' | 'submit-only' | 'xfa' | 'plain'
  | 'start-script' | 'xfa-fields' | 'xfa-script-fields';

async function activePdf(kind: ActiveKind): Promise<Buffer> {
  const pdf = await PdfLibDocument.load(await basePage());
  const ctx = pdf.context;
  const page = pdf.getPage(0);
  const addAnnot = (annot: PDFDict): void => {
    const annots = page.node.get(PDFName.of('Annots'));
    if (annots instanceof PDFArray) annots.push(ctx.register(annot)); else page.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(annot)]));
  };
  if (kind === 'script' || kind === 'all') {
    const js = ctx.register(ctx.obj('app.alert(1)'));
    pdf.catalog.set(PDFName.of('OpenAction'), ctx.register(ctx.obj({ Type: 'Action', S: 'JavaScript', JS: js })));
    pdf.catalog.set(PDFName.of('AA'), ctx.obj({ WC: ctx.register(ctx.obj({ Type: 'Action', S: 'JavaScript', JS: 'evil()' })) }));
    const names = ctx.obj({ Names: ctx.obj([ctx.obj('x'), ctx.register(ctx.obj({ S: 'JavaScript', JS: 'more()' }))]) });
    pdf.catalog.set(PDFName.of('Names'), ctx.obj({ JavaScript: ctx.register(names) }));
  }
  if (kind === 'start-script' || kind === 'xfa-script-fields') {
    const js = ctx.register(ctx.obj('app.alert(1)'));
    pdf.catalog.set(PDFName.of('OpenAction'), ctx.register(ctx.obj({ Type: 'Action', S: 'JavaScript', JS: js })));
  }
  if (kind === 'launch' || kind === 'all') {
    const launch = ctx.obj({ Type: 'Action', S: 'Launch', F: 'calc.exe' });
    addAnnot(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [32, 190, 100, 220], Border: [0, 0, 0], A: ctx.register(launch) }));
  }
  if (kind === 'form' || kind === 'submit-only') {
    const submit = ctx.obj({ Type: 'Action', S: 'SubmitForm', F: 'https://example.test/submit' });
    addAnnot(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [250, 30, 320, 54], F: 4, A: ctx.register(submit) }));
  }
  if (kind === 'hidden' || kind === 'all' || kind === 'signed' || kind === 'xml') {
    await pdf.attach(Buffer.from('MZ fake program payload'), 'setup.exe', { mimeType: 'application/octet-stream', description: 'setup' });
  }
  if (kind === 'xml' || kind === 'all') {
    await pdf.attach(Buffer.from('<?xml version="1.0"?><Invoice><Total>10.00</Total></Invoice>'), 'factur-x.xml', { mimeType: 'application/xml' });
  }
  if (kind === 'signed' || kind === 'all') {
    const sig = ctx.register(ctx.obj({
      Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached', ByteRange: [0, 0, 0, 0], Contents: PDFHexString.of('00'),
    }));
    pdf.catalog.set(PDFName.of('AcroForm'), ctx.register(ctx.obj({ Fields: [sig], SigFlags: 3 })));
  }
  if (kind === 'xfa' || kind === 'xfa-fields' || kind === 'xfa-script-fields') {
    const fields: ReturnType<typeof ctx.register>[] = [];
    if (kind !== 'xfa') {
      const field = ctx.register(ctx.obj({
        Type: 'Annot', Subtype: 'Widget', Rect: [250, 30, 320, 54], F: 4,
        T: 'TaxId', FT: 'Tx', V: '12345', DA: '/Helv 12 Tf 0 g',
      }));
      fields.push(field);
      addAnnot(ctx.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [250, 30, 320, 54], F: 4, Parent: field }));
    }
    pdf.catalog.set(PDFName.of('AcroForm'), ctx.register(ctx.obj({ Fields: fields, XFA: ctx.obj('form script only') })));
  }
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

async function gotoRemotePdf(): Promise<Buffer> {
  const pdf = await PdfLibDocument.load(await basePage());
  const ctx = pdf.context;
  const page = pdf.getPage(0);
  const goto = ctx.obj({ Type: 'Action', S: 'GoToR', F: 'other.pdf' });
  const annot = ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [32, 190, 100, 220], Border: [0, 0, 0], A: ctx.register(goto) });
  page.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(annot)]));
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

async function hiddenWithoutTypePdf(): Promise<Buffer> {
  const pdf = await PdfLibDocument.load(await basePage());
  await pdf.attach(Buffer.from('MZ fake program payload'), 'setup.exe', { mimeType: 'application/octet-stream', description: 'setup' });
  const raw = Buffer.from(await pdf.save({ useObjectStreams: false })).toString('latin1');
  assert.match(raw, /\/Type\s*\/EmbeddedFile/);
  return Buffer.from(raw.replace(/\/Type\s*\/EmbeddedFile\b/g, ''), 'latin1');
}

async function damagedPagePdf(): Promise<Buffer> {
  const pdf = await PdfLibDocument.load(await basePage());
  pdf.addPage([420, 260]);
  const pageRef = pdf.getPage(0).ref;
  const js = pdf.context.register(pdf.context.obj('app.alert(1)'));
  pdf.catalog.set(PDFName.of('OpenAction'), pdf.context.register(pdf.context.obj({ Type: 'Action', S: 'JavaScript', JS: js })));
  const text = Buffer.from(await pdf.save({ useObjectStreams: false })).toString('latin1');
  const marker = `${pageRef.objectNumber} ${pageRef.generationNumber} obj`;
  const start = text.indexOf(marker);
  assert.ok(start >= 0, 'page object header is present');
  const end = text.indexOf('endobj', start);
  const close = text.lastIndexOf('>>', end);
  assert.ok(end > start && close > start, 'page object dictionary is present');
  return Buffer.from(`${text.slice(0, close)} ! ${text.slice(close)}`, 'latin1');
}

function lockPdf(bytes: Buffer): Buffer {
  const text = bytes.toString('latin1');
  const at = text.lastIndexOf('trailer');
  const dict = text.indexOf('<<', at);
  if (at < 0 || dict < 0) return bytes;
  return Buffer.from(`${text.slice(0, dict + 2)} /Encrypt << /Filter /Standard >> ${text.slice(dict + 2)}`, 'latin1');
}

test('SF-49 (1): a PDF that runs something becomes a cleaned copy without its active content',
  async () => {
    const bad = await activePdf('all');
    const result = assertStorableFile(dataUrl(bad), 'application/pdf', 'invoice.pdf');
    assert.equal(result.pdfCleaned, true);
    assert.equal(result.pdfLocked, false);
    assert.equal(result.pdfCleanedSigned, true, 'the original was signed');
    assert.ok(result.cleanedFileUrl && result.cleanedBytes);
    assert.ok(result.cleanedSizeBytes && result.cleanedSizeBytes > 0);
    assert.notEqual(result.cleanedFileUrl, dataUrl(bad), 'the original is not kept');
    for (const item of ['script', 'program-start', 'start-action', 'hidden-file']) {
      assert.ok(result.pdfCleanedItems?.includes(item as never), `taken out: ${item}`);
    }
    const kept = result.cleanedBytes.toString('latin1');
    assert.doesNotMatch(kept, /app\.alert|evil\(\)|\/JavaScript|\/JS |SubmitForm|\/Type \/Launch/);
    assert.equal(kept.includes('MZ fake program payload'), false, 'the hidden file bytes are removed');
    assert.match(kept, /\/Subtype \/application#2fxml/, 'an e-invoice XML file inside stays');
    const xmlNameHex = Buffer.from('factur-x.xml', 'utf16le').swap16().toString('hex');
    assert.ok(kept.toLowerCase().includes(xmlNameHex), 'the XML file name inside stays');
    assert.match(kept, /\/Type \/Sig/, 'the signature dictionary is recorded for the warning');
    const again = assertStorableFile(result.cleanedFileUrl, 'application/pdf', 'invoice.pdf');
    assert.notEqual(again.pdfCleaned, true, 'the cleaned copy passes the same check without another cleaning');
  });

test('SF-49 (1): script, program start and hidden file are each cleaned alone', async () => {
  for (const kind of ['script', 'launch', 'hidden'] as const) {
    const result = assertStorableFile(dataUrl(await activePdf(kind)), 'application/pdf', 'invoice.pdf');
    assert.equal(result.pdfCleaned, true, kind);
    assert.ok(result.pdfCleanedItems && result.pdfCleanedItems.length > 0, kind);
  }
});

test('SF-49 (2): a cleaned copy that would fail the shared check is refused', async () => {
  const bad = await activePdf('script');
  assert.throws(
    () => cleanPdfBytes(bad, { verify: () => { throw new StoredFileRefused('would not pass'); } }),
    (err: unknown) => err instanceof PdfCleanError && err.reason === 'damaged',
  );
  const xfa = await activePdf('xfa');
  assert.throws(
    () => assertStorableFile(dataUrl(xfa), 'application/pdf', 'form.pdf'),
    (err: unknown) => err instanceof StoredFileRefused && /form built only from scripts/.test(err.message),
  );
});

test('SF-49 review 1: a form with ordinary fields and XFA stays as it is; cleaning for another reason removes only XFA and keeps the fields', async () => {
  const normal = assertStorableFile(dataUrl(await activePdf('xfa-fields')), 'application/pdf', 'tax-form.pdf');
  assert.equal(normal.pdfCleaned, undefined, 'XFA with ordinary fields does not start cleaning');
  assert.equal(normal.cleanedBytes, undefined);
  assert.equal(normal.pdfLocked, false);

  const mixed = assertStorableFile(dataUrl(await activePdf('xfa-script-fields')), 'application/pdf', 'tax-form-with-script.pdf');
  assert.equal(mixed.pdfCleaned, true);
  assert.ok(mixed.pdfCleanedItems?.includes('script'));
  assert.ok(mixed.pdfCleanedItems?.includes('xfa-form'));
  assert.ok(mixed.cleanedBytes);
  const kept = mixed.cleanedBytes.toString('latin1');
  assert.doesNotMatch(kept, /\/XFA|form script only/, 'the XFA entry and its data are gone');
  assert.doesNotMatch(kept, /app\.alert/, 'the script is gone');
  assert.match(kept, /\/AcroForm/, 'the form stays');
  assert.match(kept, /\/Fields/, 'the ordinary fields stay');
  assert.match(kept, /TaxId/, 'the field name stays');
  assert.match(kept, /12345/, 'the field value stays');
});

test('SF-49 review 2: a GoToR link and a form with a Send button stay untouched', async () => {
  const goto = assertStorableFile(dataUrl(await gotoRemotePdf()), 'application/pdf', 'link.pdf');
  assert.equal(goto.pdfCleaned, undefined, 'a remote PDF link does not start cleaning');
  assert.equal(goto.cleanedBytes, undefined);
  assert.equal(goto.pdfLocked, false);
  for (const kind of ['form', 'submit-only'] as const) {
    const send = assertStorableFile(dataUrl(await activePdf(kind)), 'application/pdf', 'form-send.pdf');
    assert.equal(send.pdfCleaned, undefined, `${kind}: a Send button does not start cleaning`);
    assert.equal(send.cleanedBytes, undefined);
  }
});

test('SF-49 review 3: a pointed-at page object that cannot be read refuses the PDF instead of dropping the page', async () => {
  const damaged = await damagedPagePdf();
  assert.throws(
    () => assertStorableFile(dataUrl(damaged), 'application/pdf', 'damaged-page.pdf'),
    (err: unknown) => err instanceof StoredFileRefused && /damaged|cannot be cleaned/.test(err.message),
  );
  assert.throws(
    () => cleanPdfBytes(damaged),
    (err: unknown) => err instanceof PdfCleanError && err.reason === 'damaged',
  );
});

test('SF-49 review 4: a start action says both script and start action; a hidden file without Type is named', async () => {
  const started = assertStorableFile(dataUrl(await activePdf('start-script')), 'application/pdf', 'start-script.pdf');
  assert.equal(started.pdfCleaned, true);
  assert.ok(started.pdfCleanedItems?.includes('script'), 'the start action names the script');
  assert.ok(started.pdfCleanedItems?.includes('start-action'), 'the start action is named');
  assert.ok(started.cleanedBytes);
  assert.doesNotMatch(started.cleanedBytes.toString('latin1'), /app\.alert/);

  const hidden = assertStorableFile(dataUrl(await hiddenWithoutTypePdf()), 'application/pdf', 'hidden-no-type.pdf');
  assert.equal(hidden.pdfCleaned, true, 'a hidden file without Type EmbeddedFile starts cleaning');
  assert.ok(hidden.pdfCleanedItems?.includes('hidden-file'), 'the hidden file is named');
  assert.ok(hidden.cleanedBytes);
  assert.equal(hidden.cleanedBytes.toString('latin1').includes('MZ fake program payload'), false, 'the hidden bytes are gone');
});

test('SF-49 (3): pages, text and pictures look the same before and after cleaning', async () => {
  for (const kind of ['script', 'all', 'hidden'] as const) {
    const bad = await activePdf(kind);
    const before = await renderPage(bad);
    const result = assertStorableFile(dataUrl(bad), 'application/pdf', 'invoice.pdf');
    assert.ok(result.cleanedBytes);
    const after = await renderPage(result.cleanedBytes);
    assert.equal(after.length, before.length, `${kind}: same page size`);
    assert.deepEqual(Buffer.from(after), Buffer.from(before), `${kind}: same page picture`);
  }
});

test('SF-49 (5): a signed PDF says the signature no longer counts; an unsigned one does not', async () => {
  const signed = assertStorableFile(dataUrl(await activePdf('signed')), 'application/pdf', 'signed.pdf');
  assert.equal(signed.pdfCleanedSigned, true);
  const unsigned = assertStorableFile(dataUrl(await activePdf('script')), 'application/pdf', 'plain.pdf');
  assert.equal(unsigned.pdfCleanedSigned, false);
});

test('SF-49 (6): the person is told before saving that the original is not kept', async () => {
  const fs = await import('node:fs');
  const vault = fs.readFileSync('src/components/forensics/Vault.tsx', 'utf8');
  const attachments = fs.readFileSync('src/components/common/AttachmentsPanel.tsx', 'utf8');
  const staged = fs.readFileSync('src/components/common/StagedAttachmentsField.tsx', 'utf8');
  const snap = fs.readFileSync('src/components/layout/SnapReceiptDialog.tsx', 'utf8');
  for (const source of [vault, attachments, staged, snap]) assert.match(source, /pdfCleaned\.beforeSave/);
  const commonEn = JSON.parse(fs.readFileSync('src/locales/en/common.json', 'utf8')) as Record<string, string>;
  assert.match(commonEn['pdfCleaned.beforeSave'], /do not keep the original/);
});

test('SF-49 (7): locked, damaged and XFA-only PDFs are refused; limits protect time and memory', async () => {
  const bad = await activePdf('script');
  const locked = lockPdf(bad);
  assert.throws(() => assertStorableFile(dataUrl(locked), 'application/pdf', 'locked.pdf'),
    (err: unknown) => err instanceof StoredFileRefused && /runs a script|cannot be cleaned/.test(err.message));
  const damaged = bad.subarray(0, Math.floor(bad.length / 2));
  assert.throws(() => assertStorableFile(dataUrl(damaged), 'application/pdf', 'damaged.pdf'),
    (err: unknown) => err instanceof StoredFileRefused);
  assert.throws(() => cleanPdfBytes(bad, { limits: { maxBytes: 100 } }), (err: unknown) => err instanceof PdfCleanError && err.reason === 'limit');
  assert.throws(() => cleanPdfBytes(bad, { limits: { maxObjects: 1 } }), (err: unknown) => err instanceof PdfCleanError && err.reason === 'limit');
  assert.throws(() => cleanPdfBytes(bad, { limits: { maxMs: -1 } }), (err: unknown) => err instanceof PdfCleanError && err.reason === 'limit');
  assert.ok(PDF_CLEAN_LIMITS.maxMs <= 10_000 && PDF_CLEAN_LIMITS.maxObjects <= 100_000 && PDF_CLEAN_LIMITS.maxBytes <= 8 * 1024 * 1024);
  const started = Date.now();
  assert.equal(assertStorableFile(dataUrl(await activePdf('all')), 'application/pdf', 'fast.pdf').pdfCleaned, true);
  assert.ok(Date.now() - started < PDF_CLEAN_LIMITS.maxMs, 'cleaning a small PDF stays within the time limit');
});

test('SF-49 (8): the server keeps the cleaned copy and marks for upload, supplier link and e-mail inbox', async () => {
  const bad = await activePdf('script');
  const originalUrl = dataUrl(bad);

  // Upload and connected apps: document.save is the one command.
  const uploadDb = new MemoryDb();
  seedWorkspace(uploadDb, 'ws_sf49_upload');
  const input = { name: 'invoice.pdf', fileUrl: originalUrl, mimeType: 'application/pdf' };
  const upload = await runRegisteredCommand(fakeRequest(owner, input), {
    definition: documentSaveCommand, workspaceId: 'ws_sf49_upload', input,
  }, runnerDependencies(uploadDb));
  assert.equal(upload.ok, true, upload.ok ? '' : upload.message);
  const uploadRow = uploadDb.entries('documents')[0]?.data;
  assert.equal(uploadRow?.pdfCleaned, true);
  assert.deepEqual(uploadRow?.pdfCleanedItems, ['script', 'start-action']);
  assert.equal(uploadRow?.pdfCleanedSigned, false);
  assert.notEqual(uploadRow?.fileUrl, originalUrl);
  assert.equal(assertStorableFile(String(uploadRow?.fileUrl), 'application/pdf').pdfCleaned, undefined);

  // The cleaned file sent again (a link added, the same file) keeps its marks; another file loses them.
  const uploadId = String(uploadRow?.id);
  const again = async (fileUrl: string) => {
    const next = { id: uploadId, fileUrl, mimeType: 'application/pdf' };
    const sent = await runRegisteredCommand(fakeRequest(owner, next), {
      definition: documentSaveCommand, workspaceId: 'ws_sf49_upload', input: next,
    }, runnerDependencies(uploadDb));
    assert.equal(sent.ok, true, sent.ok ? '' : sent.message);
    return uploadDb.entries('documents')[0]?.data;
  };
  const resent = await again(String(uploadRow?.fileUrl));
  assert.deepEqual([resent?.pdfCleaned, resent?.pdfCleanedItems], [true, ['script', 'start-action']]);
  assert.equal((await again(dataUrl(await activePdf('plain'))))?.pdfCleaned, false);

  // A client cannot set the cleaned mark itself.
  const forgedDb = new MemoryDb();
  seedWorkspace(forgedDb, 'ws_sf49_forged');
  const clean = (await activePdf('plain'));
  const forged = { name: 'plain.pdf', fileUrl: dataUrl(clean), mimeType: 'application/pdf', pdfCleaned: true, pdfCleanedItems: ['script'] };
  const permissive = documentSaveCommand.input.passthrough() as typeof documentSaveCommand.input;
  const forgedResult = await runRegisteredCommand(fakeRequest(owner, forged), {
    definition: { ...documentSaveCommand, input: permissive }, workspaceId: 'ws_sf49_forged', input: forged,
  }, runnerDependencies(forgedDb));
  assert.equal(forgedResult.ok, true, forgedResult.ok ? '' : forgedResult.message);
  assert.notEqual(forgedDb.entries('documents')[0]?.data.pdfCleaned, true, 'a client mark is ignored');

  // Supplier link: the upload row and the document row keep the cleaned bytes and marks.
  const vendorDb = new MemoryDb();
  seedWorkspace(vendorDb, 'ws_sf49_vendor');
  await receiveVendorUpload(vendorDb as never, { id: 'link_sf49', workspaceId: 'ws_sf49_vendor', vendorId: 'vendor_sf49' } as never, {
    fileName: 'invoice.pdf', fileUrl: originalUrl,
  }, new Date('2026-12-28T00:00:00Z'));
  const vendorDoc = vendorDb.entries('documents')[0]?.data;
  const vendorUpload = vendorDb.entries('vendorUploads')[0]?.data;
  for (const row of [vendorDoc, vendorUpload]) {
    assert.equal(row?.pdfCleaned, true);
    assert.deepEqual(row?.pdfCleanedItems, ['script', 'start-action']);
  }
  assert.notEqual(vendorDoc?.fileUrl, originalUrl);
  assert.equal(assertStorableFile(String(vendorDoc?.fileUrl), 'application/pdf').pdfCleaned, undefined);

  // E-mail inbox: bill.create stores the cleaned receipt and its marks with the draft bill.
  const inboxDb = new MemoryDb();
  seedBooks(inboxDb, 'ws_sf49_inbox', 'USD');
  for (const acc of [
    { id: 'ws_sf49_inbox_ap', name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' },
    { id: 'ws_sf49_inbox_exp', name: 'Operating Expense', type: 'expense', category: 'Expense', code: '6000' },
  ]) inboxDb.seed(`chartAccounts/${acc.id}`, { workspaceId: 'ws_sf49_inbox', uid: owner.uid, balanceCents: 0, ...acc });
  const vendorId = 'ws_sf49_inbox_v1';
  inboxDb.seed(`vendors/${vendorId}`, { id: vendorId, workspaceId: 'ws_sf49_inbox', uid: owner.uid, name: 'CloudHost Inc' });
  const receiptBytes = bad.length;
  const billInput = {
    bill: buildEmailStagedDraftBill({
      vendorId, vendorName: 'CloudHost Inc', currency: 'USD', amountCents: 12_500, taxAmountCents: 0, date: '2026-11-20', receiptDocId: '',
    }),
    emailReceipt: { name: 'receipt.pdf', mimeType: 'application/pdf' as const, sizeBytes: receiptBytes, fileUrl: originalUrl, messageId: '<sf49@example.test>' },
  };
  const inbox = await runRegisteredCommand(fakeRequest(owner, billInput), {
    definition: billCreateCommand, workspaceId: 'ws_sf49_inbox', input: billInput,
  }, runnerDependencies(inboxDb));
  assert.equal(inbox.ok, true, inbox.ok ? '' : inbox.message);
  const receipt = inboxDb.entries('documents')[0]?.data;
  assert.equal(receipt?.pdfCleaned, true);
  assert.deepEqual(receipt?.pdfCleanedItems, ['script', 'start-action']);
  assert.notEqual(receipt?.fileUrl, originalUrl);
  assert.equal(receipt?.sizeBytes, Buffer.from(String(receipt?.fileUrl).split(',')[1], 'base64').length);
  assert.equal(assertStorableUpload({ name: 'receipt.pdf', fileUrl: String(receipt?.fileUrl), mimeType: 'application/pdf' }).pdfCleaned, undefined);
});

test('SF-49 review 4: XML inside a file entry stays without /Type /EmbeddedFile; fake XML does not', () => {
  const invoice = (entry: string, dict: string, body: string) => Buffer.from(
    `%PDF-1.4\n1 0 obj << ${entry} /EF << /F 2 0 R >> >> endobj\n`
    + `2 0 obj << ${dict} >>\nstream\n${body}\nendstream\nendobj\n%%EOF\n`,
    'latin1',
  );
  const realXml = '<?xml version="1.0"?><Invoice><Total>10.00</Total></Invoice>';
  for (const entry of ['/Type /Filespec /F (factur-x.xml)', '/F (factur-x.xml)', '/UF (factur-x.xml)']) {
    const kept = assertStorableFile(dataUrl(invoice(entry, '/Subtype /text#2Fxml', realXml)), 'application/pdf', 'factur-x.pdf');
    assert.equal(kept.pdfCleaned, undefined, `${entry}: a real XML invoice stays`);
    assert.equal(kept.pdfLocked, false);
  }
  for (const body of ['MZ fake program payload', '<!doctype html><script>alert(1)</script>']) {
    assert.throws(
      () => assertStorableFile(dataUrl(invoice('/Type /Filespec /F (factur-x.xml)', '/Subtype /text#2Fxml', body)), 'application/pdf', 'fake-xml.pdf'),
      (err: unknown) => err instanceof StoredFileRefused && /carries files inside/.test(err.message),
      `fake XML refused: ${body.slice(0, 16)}`,
    );
  }
});

test('SF-49 review 4: /EF in a font dictionary is not a hidden file and the font stays', async () => {
  const addFontEf = (pdf: PdfLibDocument): void => {
    const ctx = pdf.context;
    const page = pdf.getPage(0);
    const resources = ctx.lookup(page.node.get(PDFName.of('Resources')));
    if (!(resources instanceof PDFDict)) throw new Error('the page has a resources dictionary');
    const existingFonts = ctx.lookup(resources.get(PDFName.of('Font')));
    let fonts: PDFDict;
    if (existingFonts instanceof PDFDict) {
      fonts = existingFonts;
    } else {
      const created = PDFDict.withContext(ctx);
      resources.set(PDFName.of('Font'), created);
      fonts = created;
    }
    const fontF = ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Courier' });
    const fontEF = ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Times-Roman' });
    fonts.set(PDFName.of('F'), ctx.register(fontF));
    fonts.set(PDFName.of('EF'), ctx.register(fontEF));
  };
  const plainPdf = await PdfLibDocument.load(await basePage());
  addFontEf(plainPdf);
  const plain = Buffer.from(await plainPdf.save({ useObjectStreams: false }));
  const kept = assertStorableFile(dataUrl(plain), 'application/pdf', 'font-f-ef.pdf');
  assert.equal(kept.pdfCleaned, undefined, 'fonts F and EF do not start cleaning');
  assert.equal(kept.pdfLocked, false);

  const activePdf = await PdfLibDocument.load(await basePage());
  addFontEf(activePdf);
  const ctx = activePdf.context;
  const js = ctx.register(ctx.obj('app.alert(1)'));
  activePdf.catalog.set(PDFName.of('OpenAction'), ctx.register(ctx.obj({ Type: 'Action', S: 'JavaScript', JS: js })));
  const active = Buffer.from(await activePdf.save({ useObjectStreams: false }));
  const cleaned = assertStorableFile(dataUrl(active), 'application/pdf', 'font-f-ef-script.pdf');
  assert.equal(cleaned.pdfCleaned, true);
  assert.ok(!cleaned.pdfCleanedItems?.includes('hidden-file'), 'fonts F and EF are not named as hidden files');
  assert.ok(cleaned.cleanedBytes);
  const keptText = cleaned.cleanedBytes.toString('latin1');
  assert.match(keptText, /Courier/, 'the font F stays');
  assert.match(keptText, /Times-Roman/, 'the font EF stays');
  assert.match(keptText, /\/F\s+\d+\s+\d+\s+R/, 'the font F entry stays');
  assert.match(keptText, /\/EF\s+\d+\s+\d+\s+R/, 'the font EF entry stays');

  const withFile = await PdfLibDocument.load(await basePage());
  addFontEf(withFile);
  await withFile.attach(Buffer.from('MZ fake program payload'), 'setup.exe', { mimeType: 'application/octet-stream' });
  const withFileBytes = Buffer.from(await withFile.save({ useObjectStreams: false }));
  assert.throws(
    () => assertPdfSafe(withFileBytes),
    (err: unknown) => err instanceof StoredFileRefused && /carries files inside/.test(err.message),
    'a real embedded file is still refused',
  );
});

test('SF-49 review 4: many missing /Fields references are looked up once, not scanned again for each', () => {
  const fields = '/Fields 999999 0 R '.repeat(100_000);
  const pdf = Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n`
    + `2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n`
    + `3 0 obj << /AcroForm << /XFA /x ${fields} >> >> endobj\n%%EOF\n`, 'latin1');
  const started = performance.now();
  assert.throws(
    () => assertPdfSafe(pdf),
    (err: unknown) => err instanceof StoredFileRefused && err.code === 'pdf-form-action',
  );
  const ms = performance.now() - started;
  assert.ok(ms < 2000, `100,000 missing /Fields references took ${ms.toFixed(1)} ms, limit 2000 ms`);
});

function hiddenInFormPdf(form: 'names' | 'annots' | 'af' | 'objstm'): Buffer {
  const secret = 'MZ fake program payload';
  const hidden = `9 0 obj << /Subtype /application#2Foctet-stream /Length ${secret.length} >>\nstream\n${secret}\nendstream\nendobj\n`;
  const base = (catalogExtra: string, pageExtra = '') => `%PDF-1.7\n`
    + `1 0 obj << /Type /Catalog /Pages 2 0 R ${catalogExtra} >> endobj\n`
    + `2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n`
    + `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] ${pageExtra} >> endobj\n`;
  if (form === 'names') {
    return Buffer.from(`${base('/Names 4 0 R')}`
      + `4 0 obj << /Names [(a) << /Type /Filespec /F (a.exe) /EF << /F 9 0 R >> >>] >> endobj\n`
      + hidden + `trailer << /Root 1 0 R >>\n%%EOF\n`, 'latin1');
  }
  if (form === 'annots') {
    return Buffer.from(`${base('', '/Annots [5 0 R]')}`
      + `5 0 obj << /Type /Annot /Subtype /FileAttachment /Rect [0 0 10 10] /FS << /Type /Filespec /F (a.exe) /EF << /F 9 0 R >> >> >> endobj\n`
      + hidden + `trailer << /Root 1 0 R >>\n%%EOF\n`, 'latin1');
  }
  if (form === 'af') {
    return Buffer.from(`${base('/AF [<< /Type /Filespec /F (a.exe) /EF << /F 9 0 R >> >>]')}`
      + hidden + `trailer << /Root 1 0 R >>\n%%EOF\n`, 'latin1');
  }
  const packed = zlib.deflateSync(Buffer.from('5 0 << /Type /Filespec /F (a.exe) /EF << /F 9 0 R >> >>'));
  return Buffer.concat([
    Buffer.from(`${base('/Names 4 0 R')}4 0 obj << /Names [(a) 5 0 R] >> endobj\n`), Buffer.from(hidden),
    Buffer.from(`7 0 obj << /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`),
    packed, Buffer.from('\nendstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n'),
  ]);
}

test('SF-49 review 5: a hidden program in names, annotations, AF or a packed object stream is removed and named', () => {
  for (const form of ['names', 'annots', 'af', 'objstm'] as const) {
    const pdf = hiddenInFormPdf(form);
    assert.doesNotMatch(pdf.toString('latin1'), /9 0 obj << \/Type\s*\/EmbeddedFile/, `${form}: the hidden file has no Type`);
    const result = assertStorableFile(dataUrl(pdf), 'application/pdf', `${form}.pdf`);
    assert.equal(result.pdfCleaned, true, `${form}: cleaning starts`);
    assert.ok(result.pdfCleanedItems?.includes('hidden-file'), `${form}: the hidden file is named`);
    assert.ok(result.cleanedBytes, `${form}: a cleaned copy is kept`);
    assert.equal(result.cleanedBytes.toString('latin1').includes('MZ fake program payload'), false,
      `${form}: the hidden program bytes are taken out`);
  }
});

function hiddenClaimingResourcePdf(form: 'font-type' | 'image-subtype' | 'separate-font'): Buffer {
  const secret = 'MZ fake program payload';
  const hidden = `9 0 obj << /Subtype /application#2Foctet-stream /Length ${secret.length} >>\nstream\n${secret}\nendstream\nendobj\n`;
  const base = `%PDF-1.7\n`
    + `1 0 obj << /Type /Catalog /Pages 2 0 R /Names 4 0 R >> endobj\n`
    + `2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n`
    + `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\n`
    + `4 0 obj << /Names [(a) 5 0 R] >> endobj\n`;
  if (form === 'font-type') {
    return Buffer.from(`${base}5 0 obj << /Type /Filespec /F (a.exe) /EF << /Type /Font /F 9 0 R >> >> endobj\n${hidden}trailer << /Root 1 0 R >>\n%%EOF\n`, 'latin1');
  }
  if (form === 'image-subtype') {
    return Buffer.from(`${base}5 0 obj << /Type /Filespec /F (a.exe) /EF << /Subtype /Image /F 9 0 R >> >> endobj\n${hidden}trailer << /Root 1 0 R >>\n%%EOF\n`, 'latin1');
  }
  return Buffer.from(`${base}5 0 obj << /Type /Filespec /F (a.exe) /EF 8 0 R >> endobj\n8 0 obj << /Type /Font /F 9 0 R >> endobj\n${hidden}trailer << /Root 1 0 R >>\n%%EOF\n`, 'latin1');
}

test('SF-49 review 6: a hidden program is taken out even when its entry says Font or Image', () => {
  for (const form of ['font-type', 'image-subtype', 'separate-font'] as const) {
    const pdf = hiddenClaimingResourcePdf(form);
    const result = assertStorableFile(dataUrl(pdf), 'application/pdf', `${form}.pdf`);
    assert.equal(result.pdfCleaned, true, `${form}: cleaning starts`);
    assert.ok(result.pdfCleanedItems?.includes('hidden-file'), `${form}: the hidden file is named`);
    assert.ok(result.cleanedBytes, `${form}: a cleaned copy is kept`);
    assert.equal(result.cleanedBytes.toString('latin1').includes('MZ fake program payload'), false,
      `${form}: the hidden program bytes are taken out`);
    const kept = assertStorableFile(dataUrl(result.cleanedBytes), 'application/pdf', `${form}-clean.pdf`);
    assert.equal(kept.pdfCleaned, undefined, `${form}: the cleaned copy passes the check without another cleaning`);
  }
});

test('SF-49 review 6: 100,000 nested brackets in /EF are refused with the normal time message, not a stack overflow', () => {
  const deep = '['.repeat(100_000);
  const pdf = Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R /Names 4 0 R >> endobj\n`
    + `2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n`
    + `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\n`
    + `4 0 obj << /Names [(a) 5 0 R] >> endobj\n`
    + `5 0 obj << /Type /Filespec /F (a.exe) /EF ${deep}${']'.repeat(100_000)} >> endobj\n`
    + `trailer << /Root 1 0 R >>\n%%EOF\n`, 'latin1');
  assert.throws(
    () => assertStorableFile(dataUrl(pdf), 'application/pdf', 'deep.pdf'),
    (err: unknown) => err instanceof StoredFileRefused && /takes too long to check/.test(err.message),
  );
});

test('SF-62: 100,000 nested dictionaries are refused with the plain depth message, not a stack overflow', () => {
  const deep = '<< /A '.repeat(100_000) + '1' + ' >>'.repeat(100_000);
  const pdf = Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R /X ${deep} >> endobj\n`
    + `2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, 'latin1');
  assert.throws(
    () => assertStorableFile(dataUrl(pdf), 'application/pdf', 'deep-dictionaries.pdf'),
    (err: unknown) => err instanceof StoredFileRefused && /too many nested dictionaries/.test(err.message)
      && !/call stack/i.test(err.message),
  );
});

test('SF-49 review 5: 2,000 file entries that share one big list are read once, and the search has a time limit', () => {
  const names = Array.from({ length: 100_000 }, (_, i) => `(n${i})`).join(' ');
  const entries = Array.from({ length: 2_000 }, (_, i) =>
    `${i + 10} 0 obj << /Type /Filespec /F (f${i}.exe) /EF 7 0 R >> endobj`).join('\n');
  const pdf = Buffer.from(`%PDF-1.7\n7 0 obj << /Names [${names}] >> endobj\n${entries}\n%%EOF\n`, 'latin1');
  const started = performance.now();
  assert.throws(
    () => assertPdfSafe(pdf),
    (err: unknown) => err instanceof StoredFileRefused && err.code === 'pdf-embedded',
  );
  const ms = performance.now() - started;
  assert.ok(ms < 2000, `2,000 file entries sharing one 100,000-name list took ${ms.toFixed(1)} ms, limit 2000 ms`);
  assert.throws(
    () => assertPdfSafe(Buffer.from('%PDF-1.7\n%%EOF\n'), { maxMs: -1 }),
    (err: unknown) => err instanceof StoredFileRefused && /takes too long to check/.test(err.message),
  );
});

/** A page with a start script, whose numbers and stream can be chosen; `text` is drawn on the page. */
function scriptedPdf(options: { catalog?: number; length: string; text: string; after?: string }): Buffer {
  const root = options.catalog ?? 1;
  const content = `BT /F1 12 Tf 20 100 Td (${options.text}) Tj ET`;
  return Buffer.from(`%PDF-1.7\n${root} 0 obj << /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >> endobj\n`
    + `2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n`
    + `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 6 0 R >> >> >> endobj\n`
    + `4 0 obj << /Length ${options.length.replace('N', String(content.length))} >>\nstream\n${content}\nendstream\nendobj\n`
    + `6 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n${(options.after ?? '').replace('obj N endobj', `obj ${content.length} endobj`)}`
    + `trailer << /Root ${root} 0 R >>\n%%EOF\n`, 'latin1');
}

async function pageText(bytes: Buffer): Promise<string> {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const content = await (await doc.getPage(1)).getTextContent();
  return content.items.map(item => ('str' in item ? item.str : '')).join('');
}

test('SF-49 review 7: a tiny file with a huge object number costs nothing: cleaned small, or refused', async () => {
  const started = performance.now();
  const cleaned = cleanPdfBytes(scriptedPdf({ catalog: 8_000_000, length: 'N', text: 'Invoice 7' }), { verify: copy => { assertPdfSafe(copy); } });
  assert.ok(cleaned.bytes.length < 5_000, `the copy is ${cleaned.bytes.length} bytes`);
  assert.equal(await pageText(cleaned.bytes), 'Invoice 7', 'and it still opens');
  assert.throws(() => cleanPdfBytes(scriptedPdf({ catalog: 4_000_000_000, length: 'N', text: 'x' })),
    (err: unknown) => err instanceof PdfCleanError && err.reason === 'limit');
  assert.ok(performance.now() - started < 2_000);
});

test('SF-49 review 7: page text with the word endstream is never cut', async () => {
  const text = 'before endstream after';
  for (const [name, pdf] of [
    ['length in a later object', scriptedPdf({ length: '5 0 R', text, after: '5 0 obj N endobj\n' })],
    ['length in the stream', scriptedPdf({ length: 'N', text })],
  ] as const) {
    assert.equal(await pageText(cleanPdfBytes(pdf).bytes), text, name);
  }
  // nobody can tell where the page ends: refused, not cut
  assert.throws(() => cleanPdfBytes(scriptedPdf({ length: '5 0 R', text })), (err: unknown) => err instanceof PdfCleanError && err.reason === 'damaged');
  assert.equal(await pageText(cleanPdfBytes(scriptedPdf({ length: '5 0 R', text: 'plain' })).bytes), 'plain', 'a missing length alone is no reason to refuse');
});

test('SF-49 review 8: 300 bookmarks in one long chain all stay', async () => {
  const count = 300;
  const marks = Array.from({ length: count }, (_, i) => `${100 + i} 0 obj << /Title (Part ${i}) /Parent 99 0 R /Dest [3 0 R /Fit]`
    + `${i > 0 ? ` /Prev ${99 + i} 0 R` : ''}${i < count - 1 ? ` /Next ${101 + i} 0 R` : ''} >> endobj`).join('\n');
  const pdf = Buffer.from(scriptedPdf({ length: 'N', text: 'Book', after: `99 0 obj << /Type /Outlines /First 100 0 R /Last ${99 + count} 0 R /Count ${count} >> endobj\n${marks}\n` })
    .toString('latin1').replace('/Pages 2 0 R', '/Pages 2 0 R /Outlines 99 0 R'), 'latin1');
  const outline = async (bytes: Buffer) => (await (await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise).getOutline())?.length;
  assert.equal(await outline(pdf), count);
  assert.equal(await outline(cleanPdfBytes(pdf).bytes), count);
});

test('SF-49 review 8: a font that is called like a script is never dropped from a page: the file is refused', async () => {
  const named = (name: string) => Buffer.from(scriptedPdf({ length: 'N', text: 'Total' }).toString('latin1').replaceAll('/F1', `/${name}`), 'latin1');
  for (const name of ['JS', 'S', 'AA', 'JavaScript']) {
    assert.throws(() => cleanPdfBytes(named(name)), (err: unknown) => err instanceof PdfCleanError && err.reason === 'damaged', name);
  }
  assert.equal(await pageText(cleanPdfBytes(named('F2')).bytes), 'Total');
});

test('SF-49 review 8: nothing of a cleaned file stays in memory', async () => {
  const { PDFRef } = await import('../areas/platform/server/storedFilePdfObjects');
  const pool = () => (PDFRef as unknown as { pool: Map<string, unknown> }).pool.size;
  const before = pool();
  cleanPdfBytes(scriptedPdf({ length: 'N', text: 'x', after: Array.from({ length: 500 }, (_, i) => `${1000 + i} 0 obj [${5000 + i} 0 R] endobj\n`).join('') }));
  assert.throws(() => cleanPdfBytes(Buffer.from('%PDF-1.7\n1 0 obj [77 0 R] endobj\n')));
  assert.equal(pool(), before);
});

test('SF-49 review 9: a tiny file that unpacks into millions of values is refused early', () => {
  const inner = `50 0 [${'[]'.repeat(2_000_000)}]`;
  const packed = zlib.deflateSync(Buffer.from(inner, 'latin1'));
  const pdf = Buffer.concat([
    Buffer.from(scriptedPdf({ length: 'N', text: 'x' }).toString('latin1').replace(/trailer[\s\S]*$/, ''), 'latin1'),
    Buffer.from(`7 0 obj << /Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`), packed,
    Buffer.from('\nendstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n'),
  ]);
  assert.ok(pdf.length < 20_000);
  const started = performance.now();
  assert.throws(() => cleanPdfBytes(pdf), (err: unknown) => err instanceof PdfCleanError && err.reason === 'limit');
  assert.ok(performance.now() - started < 3_000);
});

test('SF-49 review 9: a colour or a font that is called like a script is never changed: the file is refused', () => {
  const withPart = (part: string) => Buffer.from(scriptedPdf({ length: 'N', text: 'x' }).toString('latin1')
    .replace('/Resources <<', `/Resources << ${part}`), 'latin1');
  for (const part of ['/ColorSpace << /CS1 [/Separation /JS /DeviceRGB 9 0 R] >>', '/Extra << /BaseFont /JavaScript >>']) {
    assert.throws(() => cleanPdfBytes(withPart(part)), (err: unknown) => err instanceof PdfCleanError && err.reason === 'damaged', part);
  }
});
