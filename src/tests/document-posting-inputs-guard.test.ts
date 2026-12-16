/**
 * Review #1062 (DR-02): the fields a spread document may not change are the fields its journal is built
 * from. This reads every document field the posting builders use and fails when one is neither a
 * protected journal input nor listed, with its reason, as not affecting the document journal.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DOCUMENT_JOURNAL_INPUTS, NOT_DOCUMENT_JOURNAL_INPUTS } from '../services/ledgerPost/documentPostingInputs';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function fieldsRead(source: string, names: string[]): Set<string> {
  const found = new Set<string>();
  for (const name of names) {
    for (const m of source.matchAll(new RegExp(`\\b${name}\\??\\.([A-Za-z]+)(?:\\??\\.([A-Za-z]+))?`, 'g'))) {
      found.add(m[1]);
      if (m[1] === 'metadata' && m[2]) found.add(`metadata.${m[2]}`);
    }
  }
  return found;
}

/** The input-only helpers the builders call with the whole document (documentMath, taxLineStamp). */
function helperFields(source: string, helpers: string[]): Set<string> {
  const found = new Set<string>();
  for (const helper of helpers) {
    const start = source.indexOf(`export function ${helper}(`);
    assert.ok(start >= 0, `${helper} is still exported`);
    const body = source.slice(start, source.indexOf('\n}\n', start));
    for (const f of fieldsRead(body, ['doc'])) found.add(f);
  }
  return found;
}

test('every document field the invoice and bill journals read is protected under a spread, or explained', () => {
  const read1 = fieldsRead(read('services/ledgerPost/invoicePosting.ts'), ['invoiceData']);
  const read2 = fieldsRead(read('services/ledgerPost/billPosting.ts'), ['billData']);
  const math = helperFields(read('lib/documentMath.ts'), ['calculateDocumentTax', 'calculateDocumentNet', 'cashPostedWithDocumentCents', 'depositAppliedCents']);
  const stamp = helperFields(read('services/ledgerPost/postingCore.ts'), ['taxLineStamp', 'documentMinorRate']);
  const used = new Set([...read1, ...read2, ...math, ...stamp]);
  for (const must of ['retainageCents', 'selfAssessedTaxCents', 'amountCents', 'currency']) assert.ok(used.has(must), `the scan finds ${must}`);

  const covered = new Set<string>([...DOCUMENT_JOURNAL_INPUTS, ...Object.keys(NOT_DOCUMENT_JOURNAL_INPUTS)]);
  const unexplained = [...used].filter(f => !covered.has(f)).sort((a, b) => a.localeCompare(b));
  assert.deepEqual(unexplained, [], 'add each to DOCUMENT_JOURNAL_INPUTS, or to NOT_DOCUMENT_JOURNAL_INPUTS with why it does not change the journal');
  for (const f of DOCUMENT_JOURNAL_INPUTS) assert.ok(!(f in NOT_DOCUMENT_JOURNAL_INPUTS), `${f} is listed both ways`);
});

test('the guard uses the shared list (a nested field compares by its own value)', async () => {
  const { changedJournalInputs } = await import('../services/ledgerPost/documentPostingInputs');
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const existing = { amountCents: 100, metadata: { rateUsed: 1.3, cogsPending: false } };
  assert.deepEqual(changedJournalInputs({ retainageCents: 10 }, existing, same), ['retainageCents']);
  assert.deepEqual(changedJournalInputs({ selfAssessedTaxCents: 5 }, existing, same), ['selfAssessedTaxCents']);
  assert.deepEqual(changedJournalInputs({ metadata: { rateUsed: 1.3, cogsPending: true } }, existing, same), [], 'bookkeeping metadata is not a journal input');
  assert.deepEqual(changedJournalInputs({ metadata: { rateUsed: 1.4 } }, existing, same), ['metadata.rateUsed']);
  assert.deepEqual(changedJournalInputs({ metadata: { customTaxSource: 'new-source' } }, { metadata: { customTaxSource: 'old-source' } }, same), ['metadata.customTaxSource']);
  assert.deepEqual(changedJournalInputs({ dueDate: '2026-04-01', notes: 'x' }, existing, same), []);
});
