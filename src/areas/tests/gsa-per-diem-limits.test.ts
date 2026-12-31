/**
 * The GSA per diem import's two size limits, at the limit itself. A file of exactly 12,000,000 characters is read.
 * So is a file of 50,001 parsed rows: the limit counts the header, so that is 1 header and 50,000 data rows. This
 * runs against the unmutated source and generates no mutants. It would fail if either limit's `>` became `>=`. The refusals just over each limit are in
 * tax-mutation-gold-d36-us-a-gsa.test.ts. This file is not in the us-a Stryker group because reading 12 M characters
 * takes about 2 s, and the group's runner would pay that for every mutant.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readGsaPerDiemCsv } from '../areas/tax/domain/tax/gsaPerDiemImport';

test('GSA per diem: a file exactly at the 12 M character limit is read, not refused for its size', () => {
  // it is then refused only for having no header row
  assert.throws(() => readGsaPerDiemCsv('x'.repeat(12_000_000)), /^Error: No header row with State and Destination columns/);
});

test('GSA per diem: a file of exactly 50,000 rows is read in full', () => {
  const most = readGsaPerDiemCsv(`State,City,County,FY26 MIE\n${'TX,Houston,Harris,80\n'.repeat(50_000)}`);
  assert.equal(most.localities.length, 1);
  assert.equal(most.localities[0].seasons.length, 50_000);
  // Houston's M&IE of $80 a day, in cents
  assert.equal(most.localities[0].mieCents, 8000);
});
