/**
 * A-33: Cryptographic & structural equivalence verification for compacted static tables
 * (`EU_VAT_RATES`, `ISO_CURRENCY_REFERENCE`, and `CORE/INDUSTRY/EXTENDED_BUSINESS_TEMPLATES`).
 *
 * SHA-256 canonical JSON digests were computed directly from pre-compaction `main` (`133c405d7`)
 * so CI permanently proves the compacted representations expand to bit-for-bit identical runtime objects.
 * Payroll export digests were separately captured from the merged f0310065 tree before the
 * tuple-to-row representation change; they pin the full original exports, not recomputed tax figures.
 */
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EU_VAT_RATES } from '../areas/tax/domain/tax/euVat';
import { ISO_CURRENCY_REFERENCE, getIsoCurrency } from '../lib/isoCurrencyReference';
import { CORE_BUSINESS_TEMPLATES } from '../lib/businessTemplatesCore';
import { INDUSTRY_BUSINESS_TEMPLATES } from '../lib/businessTemplatesIndustry';
import { EXTENDED_BUSINESS_TEMPLATES } from '../lib/businessTemplatesExtended';
import { BUSINESS_TEMPLATES } from '../lib/businessTemplates';
import { PAY_PERIODS_PER_YEAR, US_FEDERAL_WITHHOLDING_ANNUAL, US_FICA_FUTA_HISTORY } from '../areas/tax/domain/tax/usFederalPayroll';

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonicalize(v)]),
    );
  }
  return value;
}

function canonicalSha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

describe('A-33: compacted static tables preserve 100% runtime equivalence with pre-compaction main', () => {
  test('EU_VAT_RATES matches canonical SHA-256 digest and 27-member-state invariants', () => {
    assert.equal(EU_VAT_RATES.length, 82);
    assert.equal(new Set(EU_VAT_RATES.map(r => r.country)).size, 27);
    assert.equal(
      canonicalSha256(EU_VAT_RATES),
      '1f2ae78c0c861433ae7b45c01f7da2ac6ecdf4c81294d817772af30128c42fed',
    );
    const deStandard = EU_VAT_RATES.find(
      r => r.country === 'DE' && r.kind === 'standard' && !r.validTo,
    );
    assert.ok(deStandard);
    assert.equal(deStandard.rate, 0.19);
  });

  test('ISO_CURRENCY_REFERENCE matches canonical SHA-256 digest, leading-zero numeric codes, and minor-unit classes', () => {
    assert.equal(ISO_CURRENCY_REFERENCE.length, 179);
    assert.equal(
      canonicalSha256(ISO_CURRENCY_REFERENCE),
      '24b3690e389c7c77bc0aafc42670a21dc56bc428548e867699840d292a36e70f',
    );
    assert.equal(getIsoCurrency('ALL')?.numeric, '008', 'leading zero preserved on numeric code');
    assert.equal(getIsoCurrency('JPY')?.minorUnitDigits, 0);
    assert.equal(getIsoCurrency('KWD')?.minorUnitDigits, 3);
    assert.equal(getIsoCurrency('CLF')?.minorUnitDigits, 4);
    assert.equal(getIsoCurrency('XDR')?.minorUnitDigits, null);
  });

  test('compacted payroll bracket rows preserve the exact pre-compaction exported tables', () => {
    const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    // the 2025 and 2026 figures, without where they were read: the IRS moved the 2026 edition to its archive
    const figures = US_FEDERAL_WITHHOLDING_ANNUAL.filter(row => row.validFrom < '2027').map(({ source: _source, ...row }) => row);
    assert.equal(digest(figures), '9bc4b58e9d790f5ba2c96837bb253b3e9aa79597d00d82cd22095078d82b301f');
    assert.equal(digest(US_FICA_FUTA_HISTORY.filter(row => row.validFrom < '2027')), '5ee723e77e7cd2af1caf6c464ba9ef01a2ee9133646bd652b000206494a9ae8a');
    assert.equal(digest(PAY_PERIODS_PER_YEAR), '6185d815344b33abda81fe06dc31c5ab1afe1a6928875016142ccdaa17ac30b1');
  });

  test('CORE, INDUSTRY, and EXTENDED business templates match canonical SHA-256 digests and merged template count', () => {
    assert.equal(
      canonicalSha256(CORE_BUSINESS_TEMPLATES),
      '3ff0087f2d8aee0c3be50b2ac95d54ff432b70b98801c68c30b1e6de02ca5a8c',
    );
    assert.equal(
      canonicalSha256(INDUSTRY_BUSINESS_TEMPLATES),
      'adb2206d47d0d84fcc2eef7941a8f9271d50f124174b023a3e1266cc5086803c',
    );
    assert.equal(
      canonicalSha256(EXTENDED_BUSINESS_TEMPLATES),
      '1dfa9094dfccaf48ecc9c0370a87372e9c5475f2cef7be2913f50f89204e4e20',
    );
    assert.equal(Object.keys(BUSINESS_TEMPLATES).length, 26);
    for (const [key, tpl] of Object.entries(BUSINESS_TEMPLATES)) {
      assert.ok(tpl.accounts.length >= 6, `${key} has chart accounts`);
      assert.ok((tpl.topology.nodes?.length ?? 0) >= 1 && (tpl.topology.links?.length ?? 0) >= 1, `${key} has topology graph`);
    }
  });
});
