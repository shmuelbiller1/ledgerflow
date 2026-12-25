import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sourceFilesForLegacyRoots } from '../../scripts/source-sets.mjs';
import { join } from 'node:path';
import { LEDGER_COLLECTIONS, isCollectionCapped, anyCollectionCapped, ledgerKeyOfCollection, type LedgerKey } from '../lib/ledgerCollections';
import { DATA_CHECKS, truncatedInputs } from '../lib/dataChecks';

/**
 * A completeness flag that can never be true is worse than no flag: the screen shows a figure worked
 * out from a list cut at its cap and says nothing.
 *
 * `useLedgerStore.truncatedCollections` is keyed by **database collection name** — the live
 * subscriber records `setCollectionTruncated(spec.collection, …)` (src/hooks/useLedgerData.ts) —
 * while the store keys the same data by field name. For every collection but one the two are the
 * same string, so `truncated.accounts` reads as correct code and is never true: accounts load from
 * `chartAccounts` (src/lib/ledgerCollections.ts:29). Twelve screens had that bug (Israel VAT,
 * financial ratios, cash flow, transfers, party trial balance, the accountant pack, dashboards…).
 *
 * Screens now ask `isCollectionCapped(truncated, key)` / `anyCollectionCapped(truncated, keys)`,
 * and this test fails if a file indexes the map with a store key again.
 */
describe('Truncation key space: store keys vs database collection names', () => {
  const files = (dir: string): string[] => sourceFilesForLegacyRoots(process.cwd(), [dir], { includeTests: true, includeGenerated: true, includeDeclarations: false })
    .filter(file => /\.(ts|tsx)$/.test(file) && !/\.test\.(ts|tsx)$/.test(file));

  /** Catch direct access to a store key on the database-keyed truncation map. */
  const directlyReadsWrongTruncationKey = (source: string, key: string): boolean => {
    const dot = new RegExp(`(?:truncated\\w*|truncatedCollections)\\??\\.${key}\\b`);
    const bracket = new RegExp(`(?:truncated\\w*|truncatedCollections)(?:\\?\\.)?\\[\\s*['"]${key}['"]\\s*\\]`);
    return dot.test(source) || bracket.test(source);
  };

  test('the guard recognizes both dot and quoted-bracket access (including optional chaining)', () => {
    for (const candidate of [
      'truncated.accounts', 'truncated?.accounts',
      's.truncatedCollections.accounts', "truncated['accounts']",
      'truncated?.["accounts"]', 'truncatedCollections["accounts"]',
    ]) {
      assert.equal(directlyReadsWrongTruncationKey(candidate, 'accounts'), true, candidate);
    }
    assert.equal(directlyReadsWrongTruncationKey('truncated.chartAccounts', 'accounts'), false);
    assert.equal(directlyReadsWrongTruncationKey('truncated.accounting', 'accounts'), false);
  });

  test('the helper reads the database collection name, so chartAccounts is not missed', () => {
    assert.equal(isCollectionCapped({ chartAccounts: true }, 'accounts'), true);
    assert.equal(isCollectionCapped({ accounts: true }, 'accounts'), false, 'nobody writes the store key');
    assert.equal(anyCollectionCapped({ chartAccounts: true }, ['customers', 'accounts']), true);
    assert.equal(anyCollectionCapped({}, ['customers', 'accounts']), false);
    // the two key spaces really do differ, and only here
    const differing = (Object.keys(LEDGER_COLLECTIONS) as LedgerKey[]).filter(k => LEDGER_COLLECTIONS[k].collection !== k);
    assert.deepEqual(differing, ['accounts']);
  });

  test('no screen indexes the truncation map with a collection key', () => {
    // `truncatedX[key]`, `truncatedX?.key`, `truncatedX.key` where key is a store key that is not the collection name
    const differing = (Object.keys(LEDGER_COLLECTIONS) as LedgerKey[]).filter(k => LEDGER_COLLECTIONS[k].collection !== k);
    const offenders: string[] = [];
    for (const file of [...files('src/components'), ...files('src/hooks')]) {
      const source = readFileSync(file, 'utf-8');
      for (const key of differing) {
        // Detect both dot-property and literal bracket-property access.
        if (directlyReadsWrongTruncationKey(source, key)) offenders.push(`${file}: ${key}`);
      }
      // a variable index over a list of store keys: the call must go through the helper
      for (const line of source.split('\n')) {
        if (!/(truncated\w*|truncatedCollections)\s*(\?\.)?\[(key|k|collection|c)\b/.test(line)) continue;
        if (/isCollectionCapped|anyCollectionCapped|DataStatusBar|browserProvenance|useServer\w+/.test(line)) continue;
        offenders.push(`${file}: ${line.trim().slice(0, 120)}`);
      }
    }
    assert.deepEqual(offenders, []);
  });

  test('a cut chart of accounts reaches the data-health checks under the key they name (AF-013)', () => {
    // the store map holds the collection name; the checks compare against store keys
    assert.deepEqual(truncatedInputs({ chartAccounts: true, transactions: false }), ['accounts']);
    // every other collection passes through unchanged
    assert.deepEqual(truncatedInputs({ invoices: true, bankLines: true }), ['invoices', 'bankLines']);
    // a collection the browser does not load is kept, not dropped
    assert.deepEqual(truncatedInputs({ stockClosings: true }), ['stockClosings']);
    assert.deepEqual(truncatedInputs(undefined), []);
    assert.equal(ledgerKeyOfCollection('chartAccounts'), 'accounts');
    assert.equal(ledgerKeyOfCollection('invoices'), 'invoices');
  });

  test('a cut chart of accounts stops the A/R control-balance check from reporting a false difference', () => {
    // the check names store keys, so it must see the chart's own cut
    const control = DATA_CHECKS.find(c => c.id === 'control-balance')!;
    const account = { id: 'ar', code: '1200', name: 'Accounts Receivable', type: 'asset', role: 'ar', openingBalance: 0 } as never;
    const base = {
      invoices: [], bills: [], accounts: [account], transactions: [], baseCurrency: 'USD', today: '2026-11-11',
      truncated: truncatedInputs({ chartAccounts: true }),
    } as never;
    const found = control.run(base);
    assert.deepEqual(found.map(f => f.id), ['control-balance-incomplete']);
    // with the same chart not cut, the check runs and finds nothing to report
    assert.deepEqual(control.run({ ...(base as object), truncated: [] } as never), []);
  });

  test('the live subscriber still records truncation under the database collection name', () => {
    const content = readFileSync(join(process.cwd(), 'src/hooks/useLedgerData.ts'), 'utf-8');
    assert.ok(content.includes('setCollectionTruncated(spec.collection, entryListPartial('),
      'the subscriber records truncation by spec.collection; screens must map store keys to it');
  });
});
