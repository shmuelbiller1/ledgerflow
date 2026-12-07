/** H-11/H-12: exercise the real A4 PDF generator with multi-page documents, without a database.
 * Letter paper and physical print checks remain open; this is not a route or printer test. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateDocumentPdf, type PdfDocument, type PdfDocumentType } from '../server/services/pdfService';
import { pdfPageCount, pdfText } from './helpers/pdfText';

const rows = Array.from({ length: 60 }, (_, i) => ({ description: `Record-${String(i + 1).padStart(2, '0')}`, quantity: 1, amountCents: 100, balanceCents: (i + 1) * 100 }));
const workspace = { name: 'Print Test Company', currency: 'USD', branding: { footer: 'Print Test Footer' } };
const documents: Array<{ type: PdfDocumentType; document: PdfDocument; language: 'en' | 'he' }> = [
  { type: 'statement', language: 'en', document: { number: 'STMT-1', customerName: 'Customer', currency: 'USD', amountCents: 6000, transactions: rows } },
  { type: 'statement', language: 'he', document: { number: 'STMT-2', customerName: 'Customer', currency: 'USD', amountCents: 6000, transactions: rows } },
  { type: 'estimate', language: 'en', document: { number: 'EST-1', customerName: 'Customer', currency: 'USD', amountCents: 6000, lines: rows } },
  { type: 'purchaseOrder', language: 'en', document: { number: 'PO-1', vendorName: 'Vendor', currency: 'USD', amountCents: 6000, items: rows } },
];

for (const { type, language, document } of documents) {
  test(`H-11/H-12: multi-page ${type} ${language} retains each row and footer in the generated A4 PDF`, async () => {
    const pdf = await generateDocumentPdf(type, document, workspace, { language });
    const pages = pdfPageCount(pdf);
    assert.ok(pages > 1, 'the fixture spans more than one page');
    assert.match(pdf.toString('latin1'), /\/MediaBox\s*\[\s*0\s+0\s+595\.28\s+841\.89\s*\]/);
    const text = pdfText(pdf);
    for (const row of rows) assert.ok(text.includes(row.description), `${row.description} appears in the PDF`);
    assert.equal(text.split('Print Test Footer').length - 1, pages, 'each page has its footer');
    const summary = type === 'statement' ? (language === 'he' ? /הרתי USD 60\.00/ : /BALANCE USD 60\.00/) : /TOTAL USD 60\.00/;
    assert.match(text, summary, 'the labeled summary amount is present');
  });
}
