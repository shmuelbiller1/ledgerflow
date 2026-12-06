/**
 * J-16: a customer statement PDF in Hebrew is laid out right to left — company and title swapped, the
 * description column on the right and the amount and balance columns to its left — while numbers, dates,
 * currency codes and references inside each cell still read left to right, and a long name wraps. The English
 * statement keeps today's layout. Every word pdfkit draws is recorded with its position (a layout snapshot).
 */
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { generateDocumentPdf, layoutDocumentPdf, placeOnPage, type PdfDocument } from '../server/services/pdfService';
import { DOCUMENT_WORDS } from '../lib/documentLanguage';
import { pdfText } from './helpers/pdfText';

interface Drawn { word: string; x: number; y: number }
const PAGE_WIDTH = 595.28;

// the statement as statementService builds it (src/server/services/statementService.ts), worked by hand in USD:
// opening 0.00; invoice INV-1 1,200.00 → 1,200.00; payment 500.00 → 700.00; credit note CN-1 200.00 → 500.00
const statement: PdfDocument = {
  number: 'STMT-CUST01', date: '2026-09-30', period: { startDate: '2026-09-01', endDate: '2026-09-30' },
  customerName: 'קונה בע״מ', amountCents: 50000, currency: 'USD',
  transactions: [
    { description: '2026-09-01 Opening balance', entry: { date: '2026-09-01', type: 'Opening balance', reference: '' }, amountCents: 0, balanceCents: 0 },
    { description: '2026-09-05 Invoice INV-1', entry: { date: '2026-09-05', type: 'Invoice', reference: 'INV-1' }, amountCents: 120000, balanceCents: 120000 },
    { description: '2026-09-12 Payment PAY-7', entry: { date: '2026-09-12', type: 'Payment', reference: 'PAY-7' }, amountCents: -50000, balanceCents: 70000 },
    { description: '2026-09-20 Credit note (part refunded) CN-1', entry: { date: '2026-09-20', type: 'Credit note (part refunded)', reference: 'CN-1' }, amountCents: -20000, balanceCents: 50000 },
  ],
};
const workspace = { name: 'Northwind Ltd', currency: 'USD', timezone: 'Asia/Jerusalem' };

let drawn: Drawn[] = [];
const originalText = PDFDocument.prototype.text;
beforeEach(() => {
  drawn = [];
  PDFDocument.prototype.text = function record(this: InstanceType<typeof PDFDocument>, word: unknown, x?: unknown, y?: unknown, ...rest: unknown[]) {
    if (typeof word === 'string' && typeof x === 'number' && typeof y === 'number') drawn.push({ word, x, y });
    return (originalText as (...args: unknown[]) => InstanceType<typeof PDFDocument>).call(this, word, x, y, ...rest);
  } as typeof originalText;
});
afterEach(() => { PDFDocument.prototype.text = originalText; });

const find = (word: string) => {
  const hit = drawn.find(d => d.word === word);
  assert.ok(hit, `"${word}" is printed (printed: ${drawn.map(d => d.word).join(' | ')})`);
  return hit;
};
/** The words on one printed line, left to right as they appear on paper. */
const lineOf = (word: string) => {
  const y = find(word).y;
  return drawn.filter(d => Math.abs(d.y - y) < 0.5).sort((a, b) => a.x - b.x).map(d => d.word);
};

describe('J-16: the statement PDF in Hebrew', () => {
  test('mirrored blocks: a block keeps its width, moves to the other side, and its alignment flips', () => {
    assert.deepEqual(placeOnPage('ltr', 50, 260, 'left'), { x: 50, align: 'left' });
    const company = placeOnPage('rtl', 50, 260, 'left');
    assert.ok(Math.abs(company.x - 285.28) < 1e-9, 'the company block ends at the right margin (595.28 − 50 − 260)');
    assert.equal(company.align, 'right');
    const title = placeOnPage('rtl', 320, 225.28, 'right');
    assert.ok(Math.abs(title.x - 50) < 1e-9, 'the title block starts at the left margin');
    assert.equal(title.align, 'left');
    assert.equal(placeOnPage('rtl', 0, PAGE_WIDTH, 'center').align, 'center');
  });

  test('the layout: Hebrew row kinds, numbers and dates untouched; only statements are mirrored', () => {
    const he = layoutDocumentPdf('statement', statement, workspace, { language: 'he' });
    assert.equal(he.direction, 'rtl');
    assert.deepEqual(he.rows.map(r => r.description), [
      '2026-09-01 יתרת פתיחה', '2026-09-05 חשבונית INV-1', '2026-09-12 תשלום PAY-7', '2026-09-20 הודעת זיכוי (הוחזר בחלקו) CN-1',
    ]);
    assert.deepEqual(he.rows.map(r => [r.amount, r.balance]), [
      ['USD 0.00', 'USD 0.00'], ['USD 1,200.00', 'USD 1,200.00'], ['-USD 500.00', 'USD 700.00'], ['-USD 200.00', 'USD 500.00'],
    ]);
    assert.equal(he.summary.at(-1)?.value, 'USD 500.00');
    const en = layoutDocumentPdf('statement', statement, workspace, { language: 'en' });
    assert.equal(en.direction, 'ltr');
    assert.deepEqual(en.rows.map(r => r.description), statement.transactions!.map(t => t.description), 'English prints what it printed before');
    assert.equal(layoutDocumentPdf('invoice', { number: 'INV-1', amountCents: 100, currency: 'USD' }, workspace, { language: 'he' }).direction, 'ltr', 'invoices are not changed by J-16');
    assert.equal(DOCUMENT_WORDS.he.statementEntry('Something new'), 'Something new', 'an unknown kind is printed as it is');
    assert.equal(DOCUMENT_WORDS.he.statementEntry('Vendor credit (refunded)'), 'זיכוי ספק (הוחזר)');
  });

  test('Hebrew: columns mirrored, each cell still left to right inside', async () => {
    const pdf = await generateDocumentPdf('statement', statement, workspace, { language: 'he' });
    assert.match(pdfText(pdf), /2026-09-05/);
    // header: the company on the right, the title on the left
    assert.ok(find('Northwind').x > PAGE_WIDTH / 2, 'company on the right');
    assert.ok(find('חשבון').x < PAGE_WIDTH / 2, 'the title דף חשבון on the left');
    // table header, left to right on paper: balance, amount, description
    const header = lineOf('תיאור');
    assert.deepEqual(header, ['יתרה', 'סכום', 'תיאור']);
    assert.ok(find('תיאור').x > 450, 'description heading at the right edge');
    // a row on paper, left to right: balance, amount, then the description read right to left (date first, on the right)
    assert.deepEqual(lineOf('INV-1'), ['USD', '1,200.00', 'USD', '1,200.00', 'INV-1', 'חשבונית', '2026-09-05']);
    assert.deepEqual(lineOf('PAY-7'), ['USD', '700.00', '-USD', '500.00', 'PAY-7', 'תשלום', '2026-09-12']);
    // the period: both dates whole, the start (read first, right to left) on the right
    const period = lineOf('2026-09-01').filter(w => /^\d{4}-\d{2}-\d{2}$/.test(w));
    assert.ok(period.includes('2026-09-01') && period.includes('2026-09-30'));
    assert.ok(!drawn.some(d => d.word.includes('10-90-6202')), 'no date is reversed');
    // the balance due at the foot (the last יתרה printed): the amount on the left, its label to its right
    const label = drawn.filter(d => d.word === 'יתרה').at(-1)!;
    assert.deepEqual(drawn.filter(d => Math.abs(d.y - label.y) < 0.5).sort((a, b) => a.x - b.x).map(d => d.word), ['USD', '500.00', 'יתרה']);
    // every word starts on the page
    for (const d of drawn) assert.ok(d.x >= 0 && d.x < PAGE_WIDTH, `"${d.word}" at x=${d.x}`);
  });

  test('English: the layout stays left to right, as before', async () => {
    await generateDocumentPdf('statement', statement, workspace, { language: 'en' });
    assert.ok(find('Northwind').x < PAGE_WIDTH / 2, 'company on the left');
    assert.ok(find('STATEMENT').x > PAGE_WIDTH / 2, 'title on the right');
    assert.deepEqual(lineOf('DESCRIPTION'), ['DESCRIPTION', 'AMOUNT', 'BALANCE']);
    assert.deepEqual(lineOf('INV-1'), ['2026-09-05', 'Invoice', 'INV-1', 'USD', '1,200.00', 'USD', '1,200.00']);
  });

  test('a long customer name wraps onto more lines inside the page, in both languages', async () => {
    const long = { ...statement, customerName: 'חברת השירותים המאוחדים לניהול נכסים והשקעות בצפון הארץ בע״מ — סניף חיפה והקריות' };
    await generateDocumentPdf('statement', long, workspace, { language: 'he' });
    const nameRows = new Set(drawn.filter(d => ['חברת', 'הקריות', 'והקריות'].includes(d.word)).map(d => d.y));
    assert.ok(nameRows.size >= 2, 'the name takes more than one line');
    const nameWords = drawn.filter(d => long.customerName!.split(' ').includes(d.word));
    for (const d of nameWords) assert.ok(d.x >= 50 - 0.01 && d.x <= PAGE_WIDTH - 50, `"${d.word}" inside the margins (x=${d.x})`);
    drawn = [];
    await generateDocumentPdf('statement', { ...long, customerName: 'United Property Management and Investment Services of the Northern District Limited — Haifa branch' }, workspace, { language: 'en' });
    assert.notEqual(find('United').y, find('branch').y, 'an English name wraps too');
  });

  test('KWD keeps its three decimals, left to right, on the mirrored page', async () => {
    // KWD 1.250 = 1250 fils; KWD 0.750 = 750 fils
    const kwd: PdfDocument = { ...statement, currency: 'KWD', amountCents: 750, transactions: [
      { entry: { date: '2026-09-05', type: 'Invoice', reference: 'INV-9' }, amountCents: 1250, balanceCents: 1250 },
      { entry: { date: '2026-09-06', type: 'Payment', reference: 'PAY-9' }, amountCents: -500, balanceCents: 750 },
    ] };
    await generateDocumentPdf('statement', kwd, { ...workspace, currency: 'KWD' }, { language: 'he' });
    assert.deepEqual(lineOf('INV-9'), ['KWD', '1.250', 'KWD', '1.250', 'INV-9', 'חשבונית', '2026-09-05']);
    assert.deepEqual(lineOf('PAY-9'), ['KWD', '0.750', '-KWD', '0.500', 'PAY-9', 'תשלום', '2026-09-06']);
  });
});
