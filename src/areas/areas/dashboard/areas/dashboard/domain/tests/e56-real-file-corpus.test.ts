/**
 * E-56: Real-file corpus — 30 anonymised real-shaped files (Israeli bank CSVs, US/multi-currency OFX/QFX/CSV,
 * QuickBooks Online & Xero exports, and EN/HE receipts across USD/ILS/GBP/EUR/JPY/KWD) with expected results,
 * run automatically in CI.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readIsraeliBankCsv, type IsraeliBankDateOrder } from '../areas/banking/domain/israeliBankCsv';
import { parseOFXStatement } from '../lib/ofxParser';
import { parseUsBankCsv, type UsBankCsvFormat } from '../areas/banking/domain/usBankCsv';
import { parseCsvChecked } from '../lib/csv';
import { normalizeQuickBooksCsv } from '../lib/quickBooksCsvImport';
import { normalizeXeroCsv } from '../lib/xeroChartContactsImport';
import { applyMapping, guessMapping, prepareImport, type ImportKind } from '../lib/recordImport';
import { readXeroDocumentsCsv, type XeroDateOrder, type XeroDocumentKind } from '../lib/xeroDocumentsImport';
import { parseReceiptOCR } from '../lib/algorithms/receipt-capture';
import { draftFromReply } from '../server/services/receiptOcr';

interface CorpusExpected {
  dateOrder?: string;
  shape?: string;
  lines?: unknown[];
  errorPattern?: string;
  format?: string;
  records?: unknown[];
  items?: unknown[];
  accounts?: unknown[];
  contacts?: unknown[];
  accountCodes?: string[];
  documents?: unknown[];
  skippedCount?: number;
  merchant?: string;
  dateStr?: string;
  totalCents?: number;
  taxCents?: number;
  vatNumber?: string;
  vatRatePercent?: number;
  currency?: string;
  vendorName?: string;
  date?: string;
  totalMinor?: number;
  taxMinor?: number;
  needsReview?: string[];
}

interface CorpusManifestEntry {
  id: string;
  file: string;
  category: string;
  currency: string;
  kind?: ImportKind;
  docKind?: XeroDocumentKind;
  language?: string;
  sha256: string;
  expected: CorpusExpected;
}

interface CorpusManifest {
  schema: string;
  generatedOn: string;
  count: number;
  files: CorpusManifestEntry[];
}

const corpusUrl = (name: string) => new URL(`./fixtures/e56-corpus/${name}`, import.meta.url);
const readBytes = (name: string) => readFileSync(corpusUrl(name));
const readText = (name: string) => readBytes(name).toString('utf8');
const manifest: CorpusManifest = JSON.parse(readText('manifest.json'));

describe('E-56: 30-file anonymised real-shaped corpus', () => {
  test('manifest lists exactly 30 distinct checksummed files across all required families with anonymised emails/domains', () => {
    assert.equal(manifest.schema, 'ledgerflow.e56-corpus.v1');
    assert.equal(manifest.count, 30);
    assert.equal(manifest.files.length, 30);
    assert.equal(new Set(manifest.files.map(f => f.file)).size, 30);

    const categories = new Set(manifest.files.map(f => f.category));
    for (const required of [
      'israeli-bank-csv',
      'israeli-bank-csv-refusal',
      'ofx',
      'us-bank-csv',
      'qbo-list',
      'xero-list',
      'xero-documents',
      'receipt-ocr-text',
      'receipt-ocr-json',
    ]) {
      assert.ok(categories.has(required), `missing corpus category ${required}`);
    }

    for (const entry of manifest.files) {
      const raw = readBytes(entry.file);
      assert.ok(raw.byteLength > 0, `${entry.file} must be non-empty`);
      const actualSha = createHash('sha256').update(raw).digest('hex');
      assert.equal(actualSha, entry.sha256, `SHA-256 mismatch for ${entry.file}`);
      const text = raw.toString('utf8');
      const emails = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
      for (const email of emails) {
        assert.match(email, /\.(example|test)$/i, `non-anonymised email ${email} in ${entry.file}`);
      }
    }
  });

  test('Israeli bank CSVs (01–06): Hebrew/English headers, BOM, gershayim, signed & two-column shapes, and whole-file corrupt refusal', () => {
    for (const entry of manifest.files.filter(f => f.category === 'israeli-bank-csv')) {
      const result = readIsraeliBankCsv(readText(entry.file), entry.expected.dateOrder as IsraeliBankDateOrder);
      assert.equal(result.columns.shape, entry.expected.shape, entry.file);
      assert.deepEqual(result.lines, entry.expected.lines, entry.file);
    }
    for (const entry of manifest.files.filter(f => f.category === 'israeli-bank-csv-refusal')) {
      assert.throws(
        () => readIsraeliBankCsv(readText(entry.file), entry.expected.dateOrder as IsraeliBankDateOrder),
        new RegExp(entry.expected.errorPattern ?? ''),
        entry.file,
      );
    }
  });

  test('US OFX/QFX + BofA CSV + non-2-decimal OFX refusal (07–12)', () => {
    for (const entry of manifest.files.filter(f => f.category === 'ofx')) {
      const lines = parseOFXStatement(readText(entry.file), entry.currency);
      assert.deepEqual(lines, entry.expected.lines, entry.file);
    }
    for (const entry of manifest.files.filter(f => f.category === 'ofx-refusal')) {
      assert.throws(
        () => parseOFXStatement(readText(entry.file), entry.currency),
        new RegExp(entry.expected.errorPattern ?? ''),
        entry.file,
      );
    }
    for (const entry of manifest.files.filter(f => f.category === 'us-bank-csv')) {
      const lines = parseUsBankCsv(readText(entry.file), entry.expected.format as UsBankCsvFormat);
      assert.deepEqual(lines, entry.expected.lines, entry.file);
    }
  });

  test('QuickBooks Online & Xero exports (13–20): accounts, contacts, products, and multi-line draft invoices/bills without posting balances', () => {
    for (const entry of manifest.files.filter(f => f.category === 'qbo-list')) {
      const kind = entry.kind!;
      const table = normalizeQuickBooksCsv(kind, parseCsvChecked(readText(entry.file)));
      const prepared = prepareImport(kind, applyMapping(kind, table.slice(1), guessMapping(kind, table[0])));
      assert.deepEqual(prepared.errors, [], entry.file);
      if (kind === 'accounts') {
        assert.deepEqual(
          prepared.records.map(r => ({ code: r.data.code, name: r.data.name, type: r.data.type })),
          entry.expected.records,
          entry.file,
        );
        assert.ok(prepared.records.every(r => !('balanceCents' in r.data)), 'QBO balances never post');
      } else if (kind === 'items') {
        assert.deepEqual(
          prepared.records.map(r => [r.data.name, r.data.sku, r.data.unitPriceCents, r.data.unitCostCents, r.data.quantityAtHand]),
          entry.expected.items,
          entry.file,
        );
      } else {
        assert.deepEqual(prepared.records.map(r => r.data), entry.expected.records, entry.file);
      }
    }

    for (const entry of manifest.files.filter(f => f.category === 'xero-list')) {
      const kind = entry.kind!;
      const table = normalizeXeroCsv(kind, parseCsvChecked(readText(entry.file)));
      const prepared = prepareImport(kind, applyMapping(kind, table.slice(1), guessMapping(kind, table[0])));
      assert.deepEqual(prepared.errors, [], entry.file);
      if (kind === 'accounts') {
        assert.deepEqual(
          prepared.records.map(r => [r.data.code, r.data.name, r.data.type]),
          entry.expected.accounts,
          entry.file,
        );
      } else {
        assert.deepEqual(
          prepared.records.map(r => ({
            name: r.data.name,
            email: r.data.email,
            phone: r.data.phone,
            taxId: r.data.taxId,
            website: r.data.website,
          })),
          entry.expected.contacts,
          entry.file,
        );
      }
    }

    for (const entry of manifest.files.filter(f => f.category === 'xero-documents')) {
      const result = readXeroDocumentsCsv(readText(entry.file), {
        kind: entry.docKind!,
        dateOrder: entry.expected.dateOrder as XeroDateOrder,
        currency: entry.currency,
        accountCodes: entry.expected.accountCodes ?? [],
      });
      assert.equal(result.skipped.length, entry.expected.skippedCount, entry.file);
      assert.deepEqual(
        result.documents.map(d => ({
          number: d.number,
          contactName: d.contactName,
          date: d.date,
          dueDate: d.dueDate,
          netCents: d.netCents,
          taxCents: d.taxCents,
          totalCents: d.totalCents,
        })),
        entry.expected.documents,
        entry.file,
      );
      assert.ok(result.documents.every(d => d.status === 'draft' && d.posted === false), `${entry.file} must stay unposted draft`);
    }
  });

  test('EN & HE receipts (21–30): USD/GBP/EUR/ILS text OCR + 0-decimal JPY & 3-decimal KWD structured OCR drafts', () => {
    for (const entry of manifest.files.filter(f => f.category === 'receipt-ocr-text')) {
      const lines = readText(entry.file).split(/\r?\n/);
      const reading = parseReceiptOCR(lines, []);
      assert.equal(reading.merchant, entry.expected.merchant, entry.file);
      assert.equal(reading.dateStr, entry.expected.dateStr, entry.file);
      assert.equal(reading.totalCents, entry.expected.totalCents, entry.file);
      assert.equal(reading.currency, entry.expected.currency, entry.file);
      if (entry.expected.vatNumber) {
        const vatMatch = readText(entry.file).match(/\b(\d{9})\b/);
        assert.equal(vatMatch?.[1], entry.expected.vatNumber, `${entry.file} 9-digit Israeli dealer number`);
      }
    }

    for (const entry of manifest.files.filter(f => f.category === 'receipt-ocr-json')) {
      const reply = JSON.parse(readText(entry.file));
      const draft = draftFromReply(reply, 'test-ocr-model');
      assert.equal(draft.status, 'draft', entry.file);
      assert.equal(draft.posted, false, entry.file);
      assert.equal(draft.vendorName, entry.expected.vendorName, entry.file);
      assert.equal(draft.date, entry.expected.date, entry.file);
      assert.equal(draft.currency, entry.expected.currency, entry.file);
      assert.equal(draft.totalMinor, entry.expected.totalMinor, entry.file);
      assert.equal(draft.taxMinor, entry.expected.taxMinor, entry.file);
      assert.deepEqual(draft.needsReview, entry.expected.needsReview, entry.file);
    }
  });
});
