/**
 * D-36 (il-books): the PCN874 fixture writer, Israeli document classification and Israeli
 * identifier check digits, hand-worked: a whole PCN874 file written out field by field with
 * its totals summed by hand, every refusal text, every classification branch, and check
 * digits computed by hand (weights 1,2,1,2,…; a product over 9 loses 9).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPcn874FixtureDraft, type Pcn874DraftRequest, type Pcn874FixtureDocument } from '../lib/tax/pcn874Draft';
import { classifyIsraeliDocument, israeliDocumentTitle, type IsraeliDocumentEvidence } from '../lib/tax/israeliDocumentTypes';
import { checkIsraeliIdentifier, israeliIdentifierWarning } from '../lib/tax/israeliIdentifiers';

const doc = (fields: Partial<Pcn874FixtureDocument>): Pcn874FixtureDocument => ({
  entryType: 'S', category: 'taxable-sale', counterpartyId: '514000111', invoiceDate: '2025-03-05',
  referenceGroup: '', referenceNumber: '1', vatNis: 0, baseNis: 0, sign: '+', ...fields,
});
const request = (documents: Pcn874FixtureDocument[], fields: Partial<Pcn874DraftRequest> = {}): Pcn874DraftRequest => ({
  dealerId: '123456789', month: '2025-03', generatedOn: '2025-04-10', documents, ...fields,
});

test('D-36 il-books: a PCN874 file written out by hand, totals summed by hand', () => {
  const out = buildPcn874FixtureDraft(request([
    doc({ referenceGroup: 'AB', referenceNumber: '1001', vatNis: 170, baseNis: 1000 }),
    doc({ entryType: 'L', sign: '-', referenceNumber: '1002', vatNis: 17, baseNis: 100, invoiceDate: '2025-03-31' }),
    doc({ entryType: 'Y', category: 'zero-sale', referenceNumber: '1003', baseNis: 500 }),
    doc({ entryType: 'M', category: 'zero-sale', sign: '-', referenceNumber: '1004', baseNis: 50 }),
    doc({ entryType: 'T', category: 'input-other', counterpartyId: '1', referenceNumber: '7', vatNis: 34, baseNis: 200, allocationNumber: '123' }),
    doc({ entryType: 'R', category: 'input-equipment', referenceNumber: '8', vatNis: 85, baseNis: 500 }),
    doc({ entryType: 'K', category: 'input-other', sign: '-', referenceNumber: '9', vatNis: 10, baseNis: 59 }),
    doc({ entryType: 'P', category: 'input-equipment', sign: '-', referenceNumber: '10', vatNis: 5, baseNis: 30 }),
  ]));
  // taxable sales 1000 − 100 = 900, VAT 170 − 17 = 153; zero-rate 500 − 50 = 450;
  // other inputs 34 − 10 = 24, equipment 85 − 5 = 80; net VAT 153 − 24 − 80 = 49
  const header = 'O' + '123456789' + '202503' + '1' + '20250410'
    + '+00000000900' + '+000000153' + '+00000000000' + '+000000000' + '000000004'
    + '+00000000450' + '+000000024' + '+000000080' + '000000004' + '+00000000049';
  const transactions = [
    'S' + '514000111' + '20250305' + 'AB  ' + '000001001' + '000000170' + '+' + '0000001000' + '000000000',
    'L' + '514000111' + '20250331' + '    ' + '000001002' + '000000017' + '-' + '0000000100' + '000000000',
    'Y' + '514000111' + '20250305' + '    ' + '000001003' + '000000000' + '+' + '0000000500' + '000000000',
    'M' + '514000111' + '20250305' + '    ' + '000001004' + '000000000' + '-' + '0000000050' + '000000000',
    'T' + '000000001' + '20250305' + '    ' + '000000007' + '000000034' + '+' + '0000000200' + '000000123',
    'R' + '514000111' + '20250305' + '    ' + '000000008' + '000000085' + '+' + '0000000500' + '000000000',
    'K' + '514000111' + '20250305' + '    ' + '000000009' + '000000010' + '-' + '0000000059' + '000000000',
    'P' + '514000111' + '20250305' + '    ' + '000000010' + '000000005' + '-' + '0000000030' + '000000000',
  ];
  assert.equal(header.length, 131);
  assert.deepEqual(out, {
    text: [header, ...transactions, 'X123456789'].join('\r\n') + '\r\n',
    header, transactions, closing: 'X123456789', filingReady: false,
  });
});

test('D-36 il-books: PCN874 refunds-only month nets negative; a bimonthly report spans two months', () => {
  const refund = buildPcn874FixtureDraft(request([doc({ entryType: 'T', category: 'input-other', vatNis: 34, baseNis: 200 })]));
  assert.equal(refund.header.slice(-12), '-00000000034');
  assert.equal(refund.header.slice(25, 37), '+00000000000');
  const empty = buildPcn874FixtureDraft(request([]));
  assert.equal(empty.text, empty.header + '\r\nX123456789\r\n');
  const two = buildPcn874FixtureDraft(request([doc({ invoiceDate: '2025-04-30', vatNis: 1, baseNis: 6 })], { endMonth: '2025-04' }));
  assert.equal(two.header.slice(10, 16), '202503');
  assert.throws(() => buildPcn874FixtureDraft(request([], { endMonth: '2025-05' })), /a report is one month or two months of one year/);
  assert.throws(() => buildPcn874FixtureDraft(request([], { month: '2025-12', endMonth: '2025-13' })), /a report is one month or two months of one year/);
  assert.throws(() => buildPcn874FixtureDraft(request([], { month: '2025-12', endMonth: '2026-01' })), /a report is one month or two months of one year/);
  assert.equal(buildPcn874FixtureDraft(request([], { month: '2025-12', endMonth: '2025-12' })).header.slice(10, 16), '202512');
  // eleven documents of 9,999,999,999 overflow the 11-digit taxable-sales total
  const tenDigits = Array.from({ length: 11 }, (_, index) => doc({ referenceNumber: String(index + 1), baseNis: 9999999999 }));
  assert.throws(() => buildPcn874FixtureDraft(request(tenDigits)), { message: 'Invalid PCN874 numeric field (maximum 11 digits).' });
  assert.equal(buildPcn874FixtureDraft(request(tenDigits.slice(1))).header.slice(25, 37), '+99999999990');
});

test('D-36 il-books: every PCN874 refusal, word for word', () => {
  const refuses = (message: string, req: Pcn874DraftRequest) => assert.throws(() => buildPcn874FixtureDraft(req), { message });
  refuses('Invalid PCN874 dealer ID (maximum 9 digits).', request([], { dealerId: '12345678x' }));
  refuses('Invalid PCN874 dealer ID (maximum 9 digits).', request([], { dealerId: 'x12345678' }));
  refuses('Invalid PCN874 dealer ID (maximum 9 digits).', request([], { dealerId: '1234567890' }));
  for (const month of ['2025-13', 'x2025-03', '2025-03x', '2025-00']) refuses('Invalid PCN874 month.', request([], { month }));
  refuses('Invalid PCN874 document date.', request([], { generatedOn: '2025-02-30' }));
  refuses('Unknown PCN874 entry type.', request([doc({ entryType: 'Z' as never })]));
  refuses('PCN874 type/category classification mismatch.', request([doc({ entryType: 'T' })]));
  refuses('PCN874 type/category classification mismatch.', request([doc({ category: 'input-other' })]));
  refuses('Invalid PCN874 sign.', request([doc({ sign: '*' as never })]));
  refuses('Invalid PCN874 document date.', request([doc({ invoiceDate: '2025-03-32' })]));
  refuses('PCN874 document date is outside report month.', request([doc({ invoiceDate: '2025-02-28' })]));
  refuses('PCN874 document date is outside report month.', request([doc({ invoiceDate: '2025-04-01' })]));
  refuses('Invalid PCN874 reference group.', request([doc({ referenceGroup: 'ABCDE' })]));
  refuses('Invalid PCN874 reference group.', request([doc({ referenceGroup: 'אב' })]));
  refuses('Zero-rate entry has VAT.', request([doc({ entryType: 'Y', category: 'zero-sale', vatNis: 1 })]));
  refuses('Invalid PCN874 vatNis: must be nonnegative whole NIS.', request([doc({ vatNis: -1 })]));
  refuses('Invalid PCN874 baseNis: must be nonnegative whole NIS.', request([doc({ baseNis: 1.5 })]));
  refuses('Invalid PCN874 counterparty (maximum 9 digits).', request([doc({ counterpartyId: 'abc' })]));
  refuses('Invalid PCN874 reference number (maximum 9 digits).', request([doc({ referenceNumber: '1234567890' })]));
  refuses('Invalid PCN874 VAT amount (maximum 9 digits).', request([doc({ vatNis: 1e9 })]));
  refuses('Invalid PCN874 base amount (maximum 10 digits).', request([doc({ baseNis: 1e10 })]));
  refuses('Invalid PCN874 future/allocation field (maximum 9 digits).', request([doc({ allocationNumber: '1234567890' })]));
  assert.equal(buildPcn874FixtureDraft(request([doc({ referenceGroup: 'A~ 1' })])).transactions[0].slice(18, 22), 'A~ 1');
});

const invoice = (fields: Partial<Extract<IsraeliDocumentEvidence, { source: 'invoice' }>>): IsraeliDocumentEvidence =>
  ({ source: 'invoice', lifecycle: 'issued', issuedAs: 'tax-invoice', vatStatus: 'registered', ...fields });
const credit = (fields: Partial<Extract<IsraeliDocumentEvidence, { source: 'credit-note' }>>): IsraeliDocumentEvidence =>
  ({ source: 'credit-note', lifecycle: 'issued', credits: 'tax-invoice', vatStatus: 'registered', originalInvoiceReference: 'INV-1', ...fields });
const payment = (fields: Partial<Extract<IsraeliDocumentEvidence, { source: 'payment' }>>): IsraeliDocumentEvidence =>
  ({ source: 'payment', lifecycle: 'issued', direction: 'received', receiptIssued: true, ...fields });
const review = (reason: string, status = 'needs-review') => ({ status, kind: null, titleHe: null, titleEn: null, reason });

test('D-36 il-books: every Israeli document classification branch', () => {
  const cases: Array<[IsraeliDocumentEvidence, unknown]> = [
    [invoice({ lifecycle: 'draft' }), review('Draft: no issued document has been established.', 'not-issued')],
    [invoice({ lifecycle: 'void' }), review('Voided document: inspect the original issuance and cancellation record.')],
    [payment({ lifecycle: 'void' }), review('Voided document: inspect the original issuance and cancellation record.')],
    [invoice({ lifecycle: 'archived' as never }), review('Unknown issuance state.')],
    [payment({ direction: 'made' }), review('Outgoing payments are not customer receipts.')],
    [payment({ receiptIssued: false }), review('Payment recorded, but no receipt issuance was confirmed.')],
    [payment({}), { status: 'classified', kind: 'receipt', titleHe: 'קבלה', titleEn: 'Receipt' }],
    [credit({ credits: 'unknown' }), review('Credit document does not identify its original type.')],
    [credit({ vatStatus: 'exempt' }), review('Tax-invoice credit requires a verified VAT-authorized issuer.')],
    [credit({ originalInvoiceReference: '  ' }), review('Tax-invoice credit needs a reference to its original invoice.')],
    [credit({ originalInvoiceReference: undefined }), review('Tax-invoice credit needs a reference to its original invoice.')],
    [credit({}), { status: 'classified', kind: 'credit', titleHe: 'חשבונית מס זיכוי', titleEn: 'Tax credit note' }],
    [credit({ credits: 'other', vatStatus: 'exempt' }), { status: 'classified', kind: 'credit', titleHe: 'חשבונית זיכוי', titleEn: 'Credit note' }],
    [invoice({ issuedAs: 'transaction-invoice' }), review('Transaction invoice is distinct from a tax invoice and outside the four supported types.')],
    [invoice({ issuedAs: 'unknown' }), review('Issued document type is not recorded.')],
    [invoice({ vatStatus: 'unknown' }), review('Tax invoices require a verified VAT-authorized issuer.')],
    [invoice({ issuedAs: 'tax-invoice-receipt' }), review('Combined document requires evidence that a receipt was issued on the same document.')],
    [invoice({ issuedAs: 'tax-invoice-receipt', receiptOnSameDocument: true }), { status: 'classified', kind: 'tax-invoice-receipt', titleHe: 'חשבונית מס / קבלה', titleEn: 'Tax invoice / receipt' }],
    [invoice({ receiptOnSameDocument: true }), review('Conflicting invoice type and same-document receipt evidence.')],
    [invoice({}), { status: 'classified', kind: 'tax-invoice', titleHe: 'חשבונית מס', titleEn: 'Tax invoice' }],
    [{ source: 'order', lifecycle: 'issued' } as never, review('Unsupported document source.')],
  ];
  for (const [evidence, expected] of cases) assert.deepEqual(classifyIsraeliDocument(evidence), expected, JSON.stringify(evidence));
  assert.equal(israeliDocumentTitle('receipt'), 'קבלה');
  assert.equal(israeliDocumentTitle('credit', 'en'), 'Credit note');
  assert.equal(israeliDocumentTitle('tax-invoice-receipt', 'he'), 'חשבונית מס / קבלה');
});

test('D-36 il-books: Israeli identifier check digits and every warning text', () => {
  const valid = (masked: string) => ({ state: 'valid-format', isValid: true, reason: null, masked });
  const warning = (reason: string) => ({ state: 'warning', isValid: false, reason, masked: null });
  const empty = { state: 'empty', isValid: false, reason: null, masked: null };
  // 000000018: 1×2 + 8×1 = 10. 000000059: 5×2 = 10 → 1, + 9 = 10 (a 9 at weight 1 stays 9).
  // 123456782: 1+4+3+8+5+(12→3)+7+(16→7)+2 = 40. 510000003: 5+2+3 = 10.
  assert.deepEqual(checkIsraeliIdentifier('000000018', 'identity'), valid('•••••0018'));
  assert.deepEqual(checkIsraeliIdentifier(' 1-8 ', 'identity'), valid('•••••0018'));
  assert.deepEqual(checkIsraeliIdentifier('000000059', 'identity'), valid('•••••0059'));
  assert.deepEqual(checkIsraeliIdentifier('123 456 782', 'identity'), valid('•••••6782'));
  assert.deepEqual(checkIsraeliIdentifier('510000003', 'company'), valid('•••••0003'));
  assert.deepEqual(checkIsraeliIdentifier('000000019', 'identity'), warning('checksum'));
  assert.deepEqual(checkIsraeliIdentifier('510000004', 'company'), warning('checksum'));
  assert.deepEqual(checkIsraeliIdentifier('123456782', 'company'), warning('company-prefix'));
  assert.deepEqual(checkIsraeliIdentifier('51000003', 'company'), warning('length'));
  assert.deepEqual(checkIsraeliIdentifier('0000000018', 'identity'), warning('length'));
  assert.deepEqual(checkIsraeliIdentifier('- -', 'identity'), warning('length'));
  assert.deepEqual(checkIsraeliIdentifier('000', 'identity'), warning('zero-number'));
  assert.deepEqual(checkIsraeliIdentifier('12a', 'identity'), warning('not-digits'));
  assert.deepEqual(checkIsraeliIdentifier(18, 'identity'), warning('not-digits'));
  assert.deepEqual(checkIsraeliIdentifier('', 'identity'), empty);
  assert.deepEqual(checkIsraeliIdentifier('   ', 'identity'), empty);
  assert.deepEqual(checkIsraeliIdentifier(null, 'company'), empty);
  assert.deepEqual(checkIsraeliIdentifier(undefined, 'company'), empty);
  const text = (value: string, kind: 'identity' | 'company') => israeliIdentifierWarning(checkIsraeliIdentifier(value, kind));
  assert.equal(text('12a', 'identity'), 'Use digits only, optionally separated by spaces or hyphens.');
  assert.equal(text('51000003', 'company'), 'An Israeli ID has up to 9 digits; a company number must have exactly 9.');
  assert.equal(text('123456782', 'company'), 'A company registration number must begin with 5.');
  assert.equal(text('000000019', 'identity'), 'The check digit does not match. Please review the number.');
  assert.equal(text('000', 'identity'), 'An all-zero identifier is not accepted.');
  assert.equal(text('18', 'identity'), null);
  assert.equal(text('', 'identity'), null);
});
