import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseApprovalLimit } from '../lib/invoiceApproval';
import { parseAmountToCents } from '../lib/moneyFormat';
import { sourceFilesForLegacyRoots } from '../../scripts/source-sets.mjs';

// AU-5: amounts read from text become cents exactly, never through parseFloat(x) * 100.
test('decimal text that a float gets wrong becomes the right cents', () => {
  assert.equal(Math.round(parseFloat('1.005') * 100), 100, 'the float way loses a cent');
  assert.equal(parseAmountToCents('1.005'), 101);
  assert.equal(parseAmountToCents('100', { locale: 'en-US', currency: 'JPY' }), 100, 'zero-decimal currency input does not build a decimal-comma regex');
  assert.equal(parseAmountToCents('12,500', { locale: 'en-US', currency: 'KWD' }), 12500000, 'English grouping commas retain the full thousand-unit magnitude');
  assert.equal(parseAmountToCents('12,500', { locale: 'de-DE', currency: 'KWD' }), 12500, '12.500 dinars = 12,500 fils');
  assert.equal(parseAmountToCents('12,5', { locale: 'de-DE', currency: 'TND' }), 12500, 'one fractional decimal remains one decimal, scaled to fils');
  assert.equal(parseApprovalLimit('1.005'), 101);
  assert.equal(parseApprovalLimit('1,500'), 150000);
  assert.equal(parseApprovalLimit('-3'), 0);
});

test('no server or library code turns text into cents with parseFloat(...) * 100', () => {
  const bad: string[] = [];
  const files = sourceFilesForLegacyRoots(process.cwd(), ['src/lib', 'src/server', 'src/services'], { includeTests: true, includeGenerated: true, includeDeclarations: false })
    .filter(file => /\.tsx?$/.test(file) && !/\.test\./.test(file));
  for (const rel of files) {
    const full = path.join(process.cwd(), rel);
    fs.readFileSync(full, 'utf8').split('\n').forEach((line, i) => {
      if (/parseFloat\((?:[^()]|\([^()]*\))*\)\s*\*\s*100\b/.test(line)) bad.push(`${full}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, [], 'use parseAmountToCents (src/lib/utils.ts) instead');
});
