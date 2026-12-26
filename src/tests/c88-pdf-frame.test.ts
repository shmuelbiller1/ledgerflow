/**
 * C-88 & C-55 (⚠️ AI #1 lane — strong review): every report PDF the server prints has the same header and footer
 * (src/server/services/pdfFrame.ts), right to left in Hebrew, and every server PDF with tax figures prints its
 * honest capability line (src/lib/tax/capability.ts `TAX_CAPABILITY_PDF_TABLE`) on every page.
 *
 *   - source: each server file that creates a PDF either draws both the shared header and footer, or is on the
 *     exempt list with its reason (only the cheque, printed on pre-printed stock);
 *   - output: the invoice, the statement, the delivery note and the payslip each print their title in the header
 *     and "Page x of y" on every page at the same place; the payslip also prints "Calculation only — …";
 *   - Hebrew: the frame mirrored — the company on the right, the title on the left, the page number on the left,
 *     the words inside each block still in reading order.
 */
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { allServerFiles } from '../../scripts/source-sets.mjs';
import PDFDocument from 'pdfkit';
import { generateDocumentPdf } from '../server/services/pdfService';
import { drawReportFooters, drawReportHeader, FRAME_FOOTER_SPACE } from '../server/services/pdfFrame';
import { generateDeliveryNotePdf, type DeliveryNoteLayout } from '../server/services/deliveryNotePdf';
import { generatePayslipPdf, layoutPayslip } from '../areas/payroll/server/payslipPdf';
import { TAX_CAPABILITY_COPY, TAX_CAPABILITY_PDF_TABLE, taxCapabilityPdfLine } from '../lib/tax/capability';
import { DOCUMENT_WORDS } from '../lib/documentLanguage';
import { pdfText } from './helpers/pdfText';

/** Server PDFs that do not use the frame, and why. Adding a PDF here needs a reason a reviewer can check. */
const UNFRAMED: Record<string, string> = {
  'src/server/services/chequePdf.ts': 'printed at fixed positions on pre-printed US Letter cheque stock with no margin',
};

interface Drawn { word: string; x: number; y: number; page: number }
let drawn: Drawn[] = [];
const originalText = PDFDocument.prototype.text;
beforeEach(() => {
  drawn = [];
  PDFDocument.prototype.text = function record(this: InstanceType<typeof PDFDocument>, word: unknown, x?: unknown, y?: unknown, ...rest: unknown[]) {
    if (typeof word === 'string' && typeof x === 'number' && typeof y === 'number') {
      const pages = (this as unknown as { _pageBuffer?: unknown[] })._pageBuffer || [];
      drawn.push({ word, x, y, page: Math.max(0, pages.indexOf(this.page)) });
    }
    return (originalText as (...args: unknown[]) => InstanceType<typeof PDFDocument>).call(this, word, x, y, ...rest);
  } as typeof originalText;
});
afterEach(() => { PDFDocument.prototype.text = originalText; });

/** An A4 document with the frame's two DejaVu faces registered, as the server PDFs set it up. */
function framedPdf() {
  const pdf = new PDFDocument({ size: 'A4', margin: 50, bufferPages: true });
  const fontDir = path.join(process.cwd(), 'src/server/assets/fonts');
  pdf.registerFont('body', path.join(fontDir, 'DejaVuSans.ttf'));
  pdf.registerFont('bold', path.join(fontDir, 'DejaVuSans-Bold.ttf'));
  return { pdf, page: { width: 595.28, height: 841.89, margin: 50 }, fonts: { body: 'body', bold: 'bold', latin: (s: string) => s } };
}

/** The words drawn on one page at one height, left to right. */
const lineAt = (page: number, y: number) => drawn.filter(d => d.page === page && Math.abs(d.y - y) < 0.5).sort((a, b) => a.x - b.x).map(d => d.word);
const find = (word: string, page = 0) => {
  const hit = drawn.find(d => d.word === word && d.page === page);
  assert.ok(hit, `"${word}" is printed on page ${page + 1} (printed: ${drawn.filter(d => d.page === page).map(d => d.word).join(' | ')})`);
  return hit;
};
/** Every page's footer line: "Page n of m" at the foot, right-aligned to the page's right margin. */
const footers = (pageHeight: number, margin: number) => {
  const fy = pageHeight - margin + 10;
  const pages = [...new Set(drawn.map(d => d.page))].sort((a, b) => a - b);
  return pages.map(p => lineAt(p, fy).join(' '));
};

const serverFiles = () => allServerFiles(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false })
  .filter(file => /\.ts$/.test(file))
  .map(file => path.join(process.cwd(), file));

describe('C-88: one header and footer on every server PDF', () => {
  test('source: every server file that creates a PDF draws the shared header and footer, or is exempt with a reason', () => {
    const creators = serverFiles().filter(f => /new PDFDocument\(/.test(fs.readFileSync(f, 'utf8'))).map(f => path.relative(process.cwd(), f).split(path.sep).join('/'));
    assert.deepEqual([...creators].sort((a, b) => a.localeCompare(b)), ['src/server/services/chequePdf.ts', 'src/server/services/deliveryNotePdf.ts', 'src/areas/payroll/server/payslipPdf.ts', 'src/server/services/pdfService.ts'],
      'a new server PDF must join the frame (pdfFrame.ts) or be added to UNFRAMED with its reason');
    for (const file of creators) {
      const source = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
      const framed = /drawReportHeader\(/.test(source) && /drawReportFooters\(/.test(source) && /bufferPages: true/.test(source);
      if (UNFRAMED[file]) assert.ok(!framed, `${file} is listed as unframed but is framed; take it off the list`);
      else assert.ok(framed, `${file} draws its own header or footer instead of pdfFrame.ts`);
    }
  });

  test('the invoice and the statement: title in the header, "Page x of y" at the same place on every page', async () => {
    const lines = Array.from({ length: 70 }, (_, i) => ({ description: `Line ${i + 1}`, quantity: 1, amountCents: 100 }));
    await generateDocumentPdf('invoice', { number: 'INV-88', date: '2026-12-01', amountCents: 7000, currency: 'USD', items: lines }, { name: 'Frame Books' }, {});
    assert.ok(find('INVOICE').x > 300, 'the title on the right');
    assert.ok(find('Frame').x < 100, 'the company on the left');
    const invoicePages = footers(841.89, 50);
    assert.ok(invoicePages.length >= 2, 'seventy lines run onto more pages');
    assert.deepEqual(invoicePages, invoicePages.map((_, i) => `Page ${i + 1} of ${invoicePages.length}`));
    drawn = [];
    await generateDocumentPdf('statement', { number: 'STMT-1', date: '2026-12-01', period: { startDate: '2026-11-01', endDate: '2026-11-30' }, amountCents: 0, currency: 'USD', transactions: [] }, { name: 'Frame Books', branding: { footer: 'Registered in Haifa' } }, {});
    assert.ok(find('STATEMENT').x > 300);
    assert.deepEqual(footers(841.89, 50), ['Registered in Haifa Page 1 of 1']);
  });

  test('the delivery note: the shared header (company left, title and details right) and "Page x of y" on each of its pages', async () => {
    const layout: DeliveryNoteLayout = {
      company: 'Frame Books', customer: 'Acme', order: 'SO-7', customerReference: 'PO-1', date: '2026-12-01', number: 'ABCD1234',
      rows: Array.from({ length: 60 }, (_, i) => ({ item: `Widget ${i + 1}`, quantity: String(i + 1) })),
    };
    const text = pdfText(await generateDeliveryNotePdf(layout));
    assert.match(text, /Delivery note/);
    assert.ok(find('Frame').x < 100 && find('Delivery').x > 300, 'company left, title right, as on every report PDF');
    assert.ok(find('SO-7').x > 300, 'the details under the title, on the right');
    assert.deepEqual(footers(841.89, 54), ['Page 1 of 2', 'Page 2 of 2']);
    // no row is drawn into the footer's space
    for (const d of drawn.filter(w => /^Widget$/.test(w.word))) assert.ok(d.y <= 841.89 - 54 - FRAME_FOOTER_SPACE, `row at ${d.y} stays above the footer`);
    assert.match(text, /Received in good order by/);
  });
});

describe('C-55: server PDFs with tax figures print their capability on every page', () => {
  test('the table: every listed PDF is calculation-only today and its line is the shared copy, in both languages', () => {
    assert.deepEqual(TAX_CAPABILITY_PDF_TABLE, { payslip: 'calculation' });
    assert.equal(taxCapabilityPdfLine('payslip'), TAX_CAPABILITY_COPY.calculation.summaryEn);
    assert.equal(taxCapabilityPdfLine('payslip', 'he'), TAX_CAPABILITY_COPY.calculation.summaryHe);
    assert.match(taxCapabilityPdfLine('payslip'), /^Calculation only — check these figures with an accountant/);
  });

  test('the payslip: the shared header, "Calculation only — …" above "Page 1 of 1" in its footer', async () => {
    const line = { employeeId: 'ann', name: 'Ann Lee', grossCents: 500_000, deductionsCents: 0, withheldCents: 90_000, employerTaxCents: 0, netCents: 410_000,
      taxes: { federalCents: 50_000, stateCents: 0, localCents: 0, socialSecurityCents: 31_000, medicareCents: 9_000 } };
    const layout = layoutPayslip({ date: '2026-10-31' }, line, [{ date: '2026-10-31', status: 'processed', employees: [line] }], { name: 'Frame Books', currency: 'USD' });
    assert.equal(layout.capability, taxCapabilityPdfLine('payslip'));
    const text = pdfText(await generatePayslipPdf(layout));
    assert.match(text, /Payslip/);
    assert.match(text, /Employee: Ann Lee/);
    assert.match(text, /Calculation only — check these figures with an accountant before filing with a tax authority\./);
    assert.ok(find('Frame').x < 100 && find('Payslip').x > 300, 'company left, title right');
    const fy = 792 - 54 + 10;
    assert.deepEqual(lineAt(0, fy), ['Page', '1', 'of', '1']);
    assert.equal(lineAt(0, fy - 12)[0], 'Calculation', 'the capability line sits just above the page number');
  });
});

describe('C-88: the frame right to left (Hebrew)', () => {
  test('mirrored: the company on the right, the title and details on the left, the page number on the left', async () => {
    const { pdf, page, fonts } = framedPdf();
    const he = DOCUMENT_WORDS.he;
    const y = drawReportHeader(pdf, page, fonts, { company: 'צפון בע״מ', title: he.titles.statement, meta: [[he.period, '2026-11-01 – 2026-11-30']], color: '#111827', direction: 'rtl' });
    assert.ok(y > 80, 'the content starts under the header');
    drawReportFooters(pdf, page, fonts, { footer: 'רשום בחיפה', capability: taxCapabilityPdfLine('payslip', 'he'), page: he.page, direction: 'rtl' });
    pdf.end();
    assert.ok(find('צפון').x > page.width / 2, 'the company on the right');
    assert.ok(find('חשבון').x < page.width / 2, 'the title on the left');
    assert.ok(find('2026-11-01').x < page.width / 2, 'the details under the title, dates unreversed');
    assert.ok(!drawn.some(d => d.word.includes('10-11-6202')), 'no date is reversed');
    const fy = page.height - page.margin + 10;
    const foot = drawn.filter(d => Math.abs(d.y - fy) < 0.5);
    const pageWord = foot.find(d => d.word === 'עמוד')!;
    const footerWord = foot.find(d => d.word === 'בחיפה')!;
    assert.ok(pageWord && footerWord, `footer words: ${foot.map(d => d.word).join(' | ')}`);
    assert.ok(pageWord.x < page.width / 2 && footerWord.x > page.width / 2, 'the page number on the left, the footer text on the right');
    assert.ok(drawn.some(d => Math.abs(d.y - (fy - 12)) < 0.5 && d.word === 'בלבד'), 'the Hebrew capability line above them');
  });
});

describe('C-88: a long detail stays in its column (#1293 audit S3)', () => {
  test('a 120-character addressee wraps under the title instead of running across the company name', async () => {
    const { pdf, page, fonts } = framedPdf();
    const longName = 'Northern Regional Hospitality and Catering Supplies Cooperative Society Limited of the Upper Galilee District West';
    const shortPdf = framedPdf().pdf;
    const short = drawReportHeader(shortPdf, page, fonts, { company: 'Acme', title: 'DELIVERY NOTE', meta: [['Number', 'DN-1'], ['To', 'Bob']], color: '#111827' });
    shortPdf.end();
    drawn = [];
    const y = drawReportHeader(pdf, page, fonts, { company: 'Acme', title: 'DELIVERY NOTE', meta: [['Number', 'DN-1'], ['To', longName]], color: '#111827' });
    pdf.end();
    const details = drawn.filter(d => longName.split(' ').includes(d.word));
    assert.ok(details.length >= longName.split(' ').length, 'every word of the addressee is printed');
    for (const word of details) assert.ok(word.x >= 320, `"${word.word}" stays in the details column (x=${word.x.toFixed(1)})`);
    assert.ok(new Set(details.map(d => d.y)).size > 1, 'the addressee wraps onto more than one line');
    assert.ok(y > short, 'the header grows to fit, so the content starts below the last detail line');
  });
});

describe('the rest of the #1293 audit (AI #3): S3 mirrored, and long payslips stay above the footer', () => {
  const page = { width: 595.28, height: 841.89, margin: 50 };

  test('S3, mirrored: on a Hebrew page the wrapped details stay left of the company column', () => {
    const pdf = new PDFDocument({ size: 'A4', margin: 50, bufferPages: true });
    const fontDir = path.join(process.cwd(), 'src/server/assets/fonts');
    pdf.registerFont('body', path.join(fontDir, 'DejaVuSans.ttf'));
    pdf.registerFont('bold', path.join(fontDir, 'DejaVuSans-Bold.ttf'));
    const fonts = { body: 'body', bold: 'bold', latin: (s: string) => s };
    const longHe = 'אגודה שיתופית אזורית למים ותשתיות של הגליל העליון, בניין ארבע, קריית שמונה, ליד הכיכר המרכזית';
    drawReportHeader(pdf, page, fonts, { company: 'צפון בע״מ', title: DOCUMENT_WORDS.he.titles.statement, meta: [['אל', longHe]], color: '#111827', direction: 'rtl' });
    pdf.end();
    const words = new Set(longHe.split(' ').map(w => [...w].reverse().join('')).concat(longHe.split(' ')));
    const details = drawn.filter(d => words.has(d.word));
    assert.ok(details.length > 5, `the details are printed (${drawn.map(d => d.word).join(' | ')})`);
    for (const d of details) assert.ok(d.x <= page.width - 320, `"${d.word}" at x=${d.x.toFixed(1)} stays in the left-hand column`);
    assert.ok(new Set(details.map(d => d.y)).size >= 2, 'wrapped');
  });

  test('nit 5: a long payslip breaks pages above the footer, with the capability line on every page', async () => {
    const line = { employeeId: 'ann', name: 'Ann Lee', grossCents: 500_000, deductionsCents: 0, withheldCents: 90_000, employerTaxCents: 0, netCents: 410_000,
      taxes: { federalCents: 50_000, stateCents: 0, localCents: 0, socialSecurityCents: 31_000, medicareCents: 9_000 } };
    const layout = layoutPayslip({ date: '2026-10-31' }, line, [{ date: '2026-10-31', status: 'processed', employees: [line] }], { name: 'Frame Books', currency: 'USD' });
    const many = { ...layout, rows: Array.from({ length: 60 }, (_, i) => ({ label: `Deduction ${i + 1}`, amount: 'USD 1.00' })) };
    const text = pdfText(await generatePayslipPdf(many));
    assert.match(text, /Deduction 60/);
    const fy = 792 - 54 + 10;
    const pages = [...new Set(drawn.map(d => d.page))].sort((a, b) => a - b);
    assert.ok(pages.length >= 2, 'more than one page');
    for (const p of pages) {
      assert.equal(lineAt(p, fy - 12)[0], 'Calculation', `page ${p + 1} carries the capability line`);
      for (const d of drawn.filter(w => w.page === p && /^Deduction$/.test(w.word))) assert.ok(d.y <= 792 - 54 - FRAME_FOOTER_SPACE, `row at ${d.y} on page ${p + 1} stays above the footer`);
    }
  });
});
