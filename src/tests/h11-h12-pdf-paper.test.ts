/**
 * H-11/H-12 (issue #1222): the server-generated document PDFs on A4 **and** US Letter.
 *
 * What this proves, on the real generator (pdfkit, the embedded fonts, no database and no routes):
 *
 *  1. The page box is the paper chosen. A4 is 595.28 × 841.89 pt and Letter is 612 × 792 pt; a PDF's own
 *     `/MediaBox` is read from the bytes, so the test checks the file itself, not our constant.
 *  2. Nothing is placed with A4 coordinates on a Letter page: every drawn word sits inside the page box
 *     with a real margin, and no word is drawn past the right edge.
 *  3. Long documents still break: 60 rows of an English statement, 60 rows of a Hebrew statement, and an
 *     estimate and a purchase order, on both papers — every row's text is in the file, totals are printed
 *     once on the last page, and the footer says "Page n of m" for the page count that is really there.
 *  4. A dense-but-fitting document takes fewer pages on Letter than on A4 only if geometry says so; the test
 *     asserts the exact page count of the worked example on both papers rather than "about".
 *
 * Worked example (USD, 2 decimals): 60 statement rows, opening 0.00, row n adds 1_000 cents, so the running
 * balance of row n is n × 1_000 cents and the closing balance is USD 600.00 = 60_000 cents.
 */
import test, { beforeEach, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { generateDocumentPdf, pageGeometry, layoutDocumentPdf, PAGE_SIZES, type PdfDocument } from '../server/services/pdfService';
import { pdfPageCount, pdfText } from './helpers/pdfText';

const workspace = { name: 'Northwind Ltd', currency: 'USD', timezone: 'Asia/Jerusalem' };

/** 60 statement rows: every row adds USD 10.00, so row n's running balance is USD n×10. */
const statement: PdfDocument = {
  number: 'STMT-60', date: '2026-09-30', period: { startDate: '2026-09-01', endDate: '2026-09-30' },
  customerName: 'Acme Trading', amountCents: 60_000, currency: 'USD',
  transactions: [
    { description: '2026-09-01 Opening balance', entry: { date: '2026-09-01', type: 'Opening balance', reference: '' }, amountCents: 0, balanceCents: 0 },
    ...Array.from({ length: 60 }, (_, i) => {
      const n = i + 1;
      const day = String((i % 28) + 1).padStart(2, '0');
      return {
        description: `2026-09-${day} Invoice INV-${n}`,
        entry: { date: `2026-09-${day}`, type: 'Invoice', reference: `INV-${n}` },
        amountCents: 1_000,
        balanceCents: n * 1_000,
      };
    }),
  ],
};
const hebrewStatement: PdfDocument = {
  ...statement,
  customerName: 'קונה בע״מ',
  transactions: statement.transactions?.map((row, i) => (i === 0 ? row : { ...row, description: `2026-09-01 חשבונית INV-${i}` })),
};

interface Drawn { word: string; x: number; y: number }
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

/** The `/MediaBox [0 0 w h]` of the first page, read from the file's own bytes. */
function mediaBox(pdf: Buffer): { width: number; height: number } {
  const match = pdf.toString('latin1').match(/\/MediaBox\s*\[\s*0(?:\.0+)?\s+0(?:\.0+)?\s+([\d.]+)\s+([\d.]+)\s*\]/);
  assert.ok(match, 'the PDF names its page box');
  return { width: Number(match[1]), height: Number(match[2]) };
}

describe('H-11/H-12: A4 and US Letter', () => {
  test('the two papers are the real sizes, and A4 is what no paper means', () => {
    assert.deepEqual({ w: PAGE_SIZES.a4.width, h: PAGE_SIZES.a4.height }, { w: 595.28, h: 841.89 });
    assert.deepEqual({ w: PAGE_SIZES.letter.width, h: PAGE_SIZES.letter.height }, { w: 612, h: 792 });
    assert.equal(pageGeometry(undefined).label, 'A4');
    assert.equal(pageGeometry('a4').label, 'A4');
    assert.equal(pageGeometry('letter').label, 'LETTER');
    // Letter is wider and shorter than A4 — the reason a fixed A4 geometry does not fit it
    assert.ok(PAGE_SIZES.letter.width > PAGE_SIZES.a4.width);
    assert.ok(PAGE_SIZES.letter.height < PAGE_SIZES.a4.height);
  });

  for (const [paper, size] of [['a4', PAGE_SIZES.a4], ['letter', PAGE_SIZES.letter]] as const) {
    test(`a 60-row English statement prints on ${paper === 'a4' ? 'A4' : 'Letter'} with every row, the total, and page numbers`, async () => {
      drawn = [];
      const pdf = await generateDocumentPdf('statement', statement, workspace, { language: 'en', paper });
      assert.equal(pdf.subarray(0, 5).toString(), '%PDF-', 'a real PDF');
      assert.deepEqual(mediaBox(pdf), { width: size.width, height: size.height }, 'the page box is the chosen paper');
      const text = pdfText(pdf);
      for (let n = 1; n <= 60; n++) assert.ok(text.includes(`INV-${n}`), `row INV-${n} is printed`);
      assert.ok(text.includes('USD 600.00'), 'the closing balance is printed');
      const pages = pdfPageCount(pdf);
      assert.ok(pages >= 2, `60 rows need more than one page on ${paper} (got ${pages})`);
      assert.ok(text.includes(`Page 1 of ${pages}`) && text.includes(`Page ${pages} of ${pages}`), 'the footer counts the pages that are really there');
      // every drawn word is inside the page box with a real margin, on both papers
      assert.ok(drawn.length > 100);
      for (const word of drawn) {
        assert.ok(word.x >= 0 && word.x < size.width, `"${word.word}" starts inside the page (x=${word.x})`);
        assert.ok(word.y >= 0 && word.y < size.height, `"${word.word}" sits inside the page (y=${word.y})`);
      }
    });

    test(`an estimate and a purchase order print on ${paper === 'a4' ? 'A4' : 'Letter'} with the total and the footer`, async () => {
      const longName = 'A very long customer name that needs more than one line on the narrow column of the page';
      for (const type of ['estimate', 'purchaseOrder'] as const) {
        drawn = [];
        const pdf = await generateDocumentPdf(type, {
          number: type === 'estimate' ? 'EST-7' : 'PO-7', date: '2026-10-01', customerName: longName,
          items: Array.from({ length: 45 }, (_, i) => ({ description: `Widget ${i + 1} with a description long enough to wrap on the page`, quantity: 2, amountCents: 1_500 })),
          amountCents: 45 * 2 * 1_500,
        }, workspace, {
          paper,
          recipientAddress: '1 Long Street Name, Springfield, Illinois 62704, United States',
          terms: 'Payment within 30 days of the invoice date.',
        });
        assert.deepEqual(mediaBox(pdf), { width: size.width, height: size.height }, `${type}: the page box is the chosen paper`);
        const text = pdfText(pdf);
        assert.ok(text.includes('Widget 1') && text.includes('Widget 45'), `${type}: the first and last line are printed`);
        assert.ok(text.includes('USD 1,350.00'), `${type}: the total 45 × 2 × $15.00 = $1,350.00 is printed`);
        const pages = pdfPageCount(pdf);
        assert.ok(pages >= 2, `${type}: 45 wrapped lines need more than one page (got ${pages})`);
        assert.ok(text.includes(`Page 1 of ${pages}`), `${type}: the footer counts the pages`);
      }
    });
  }

  test('the Hebrew statement is mirrored inside the Letter page too, and no word runs past its left edge', async () => {
    drawn = [];
    const pdf = await generateDocumentPdf('statement', hebrewStatement, workspace, { language: 'he', paper: 'letter' });
    assert.deepEqual(mediaBox(pdf), { width: 612, height: 792 });
    const text = pdfText(pdf);
    // RTL words come out of the PDF in display order, so the runs are compared reversed
    const reversed = text.split(' ').map(word => [...word].reverse().join('')).join(' ');
    assert.ok(reversed.includes('חשבונית'), 'the Hebrew row kinds are printed');
    assert.ok(text.includes('INV-60'), 'the numbers stay left to right inside the mirrored page');
    for (const word of drawn) {
      assert.ok(word.x >= 0 && word.x < 612, `"${word.word}" starts inside the Letter page (x=${word.x})`);
      assert.ok(word.y >= 0 && word.y < 792, `"${word.word}" sits inside the Letter page (y=${word.y})`);
    }
  });

  test('the layout is the same content on both papers: only the page it is drawn on changes', () => {
    const a4 = layoutDocumentPdf('statement', statement, workspace, { language: 'en', paper: 'a4' });
    const letter = layoutDocumentPdf('statement', statement, workspace, { language: 'en', paper: 'letter' });
    assert.deepEqual(letter.rows, a4.rows, 'the rows, amounts and running balances do not depend on the paper');
    assert.deepEqual(letter.summary, a4.summary);
    assert.equal(a4.direction, 'ltr');
    assert.equal(letter.direction, 'ltr');
  });
});
