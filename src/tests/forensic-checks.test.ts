/** The Forensic Auditor's checks (H-16). */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { ledgerComplianceStats } from '../lib/forensicChecks';
import { lineAmount } from '../lib/txFilters';
import { makeTransaction } from './fixtures';

const count = (stats: ReturnType<typeof ledgerComplianceStats>, label: string) => stats.find(s => s.label === label)!.count;

describe('forensic checks', () => {
  test('a balanced foreign-currency entry is not called unbalanced (L-164)', () => {
    // Historical Math.round check: +5.5 rounds to 6 and -5.5 to -5.
    // Current read-time conversion mirrors negative ties, so this pair now cancels.
    const eur = makeTransaction({ id: 'e', currency: 'EUR', exchangeRate: 1.1, lines: [{ accountId: 'a', accountName: 'A', amountCents: 5 }, { accountId: 'b', accountName: 'B', amountCents: -5 }] });
    assert.equal(eur.lines.reduce((s, l) => s + Math.round(l.amountCents * 1.1), 0), 1, 'historical asymmetric check');
    assert.deepEqual(eur.lines.map(l => lineAmount(l, eur, 'USD')), [6, -6]);
    assert.equal(eur.lines.reduce((s, l) => s + lineAmount(l, eur, 'USD'), 0), 0);
    assert.equal(count(ledgerComplianceStats([eur]), 'Unbalanced Journal Entries'), 0);
  });

  test('source-balanced three-line FX can still have a read-time rounding residual, not a source imbalance', () => {
    const eur = makeTransaction({ id: 'three', currency: 'EUR', exchangeRate: 1.1, lines: [
      { accountId: 'a', accountName: 'A', amountCents: 5 },
      { accountId: 'b', accountName: 'B', amountCents: 5 },
      { accountId: 'c', accountName: 'C', amountCents: -10 },
    ] });
    assert.deepEqual(eur.lines.map(l => lineAmount(l, eur, 'USD')), [6, 6, -11]);
    assert.equal(eur.lines.reduce((s, l) => s + lineAmount(l, eur, 'USD'), 0), 1);
    assert.equal(count(ledgerComplianceStats([eur]), 'Unbalanced Journal Entries'), 0,
      'forensic validation must retain its source-currency balance contract, not sum independently rounded home lines');
  });

  test('a really unbalanced entry is counted; drafts are left out', () => {
    const bad = makeTransaction({ id: 'x', lines: [{ accountId: 'a', accountName: 'A', amountCents: 100 }, { accountId: 'b', accountName: 'B', amountCents: -90 }] });
    const draft = makeTransaction({ id: 'd', status: 'draft', lines: [{ accountId: 'a', accountName: 'A', amountCents: 1 }] });
    const stats = ledgerComplianceStats([bad, draft]);
    assert.equal(count(stats, 'Unbalanced Journal Entries'), 1);
    assert.equal(stats[0].status, 'fail');
  });

  test('possible duplicates: same amount, date and payee', () => {
    const t = (id: string) => makeTransaction({ id, totalAmountCents: 5000, date: '2026-05-01', payee: 'Acme', lines: [{ accountId: 'a', accountName: 'A', amountCents: 5000 }, { accountId: 'b', accountName: 'B', amountCents: -5000 }] });
    assert.equal(count(ledgerComplianceStats([t('1'), t('2'), t('3')]), 'Potential Redundant Entries'), 2);
  });
});
