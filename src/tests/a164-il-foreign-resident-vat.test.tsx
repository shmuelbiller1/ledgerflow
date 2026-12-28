/**
 * A-164: Israel VAT zero-rating on services to foreign residents —
 * Value Added Tax Law, 5736-1975, §30(a)(5) & §30(c), and VAT Regulations §12A.
 *
 * Hand-worked figures across 2-, 0-, and 3-decimal currencies:
 *  1. ILS (2 decimals):
 *     - Qualifying 2026 consulting invoice to Berlin GmbH (`DE`): ₪50,000.00 (5_000_000 agorot) ->
 *       0% zero_rated -> VAT = 0 agorot, gross = 5_000_000 agorot.
 *     - Disqualified by Israeli co-beneficiary in Israel (§30(a)(5) proviso) in 2026 (18%):
 *       5_000_000 × 0.18 = 900_000 agorot (₪9,000.00), gross = 5_900_000 agorot (₪59,000.00).
 *     - Disqualified by asset in Israel in 2024 (17%):
 *       5_000_000 × 0.17 = 850_000 agorot (₪8,500.00), gross = 5_850_000 agorot (₪58,500.00).
 *  2. JPY (0 decimals):
 *     - Qualifying 2026 SaaS service to Tokyo KK (`JP`): ¥800,000 (800_000 yen) -> VAT = 0, gross = 800_000.
 *     - Missing Reg. §12A written agreement in 2026 (18%): 800_000 × 0.18 = 144_000 yen (¥144,000), gross = 944_000.
 *  3. KWD (3 decimals):
 *     - Qualifying 2026 advisory invoice to Kuwait Co (`KW`): KWD 1,250.000 (1_250_000 fils) -> VAT = 0.
 *     - Disqualified by §30(c) management in Israel in 2026 (18%): 1_250_000 × 0.18 = 225_000 fils (KWD 225.000),
 *       gross = 1_475_000 fils (KWD 1,475.000).
 */
import './helpers/dom';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  evaluateIlForeignResidentService,
  foreignResidentInvoicesCsvRows,
  foreignResidentInvoicesReview,
  ilForeignResidentServicesPack,
} from '../areas/tax/domain/tax/ilForeignResidentServices';
import { composeFacts } from '../lib/rules/facts';
import { evaluateRules } from '../lib/rules/rules';
import { taxRulePackProblems } from '../lib/rules/packs/index';
import TaxExemptionNotice from '../components/sales/TaxExemptionNotice';
import { useAuthStore } from '../stores/useAuthStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import type { TaxProfiles } from '../areas/tax/domain/tax/profile';

afterEach(() => {
  cleanup();
});

describe('A-164: ilForeignResidentServicesPack rule-graph evaluation & Reg. §12A evidence gate', () => {
  it('passes pack linting (`status: calculation`), blocks unverified buyerCountry, and applies when verified', () => {
    assert.deepEqual(taxRulePackProblems(), []);
    const pack = ilForeignResidentServicesPack();
    for (const rule of pack.rules) {
      assert.equal(rule.status, 'calculation');
      assert.match(rule.source.url, /^https:\/\//);
    }

    // Unverified declaration: blocked because Reg. §12A requires verified foreign-resident evidence
    const declaredOnly = composeFacts({
      books: [
        { attribute: 'country', value: 'IL' },
        { attribute: 'buyerCountry', value: 'DE' },
        { attribute: 'supplyKind', value: 'services' },
      ],
    }, {}, [], '2026-06-15');
    const blocked = evaluateRules(pack.rules, declaredOnly, { date: '2026-06-15', scope: 'line' });
    assert.equal(blocked.applied.length, 0);
    assert.equal(blocked.blocked.length, 1);
    assert.deepEqual(blocked.blocked[0].unverified, ['buyerCountry']);

    // Verified Reg. §12A contract/declaration: applies 2025+ rule (18% fallback) on 2026-06-15 and 2015-2024 rule (17% fallback) on 2024-06-15
    const verified2026 = composeFacts({
      books: [
        { attribute: 'country', value: 'IL' },
        {
          attribute: 'buyerCountry',
          value: 'DE',
          evidence: { kind: 'document', ref: 'REG12A-BERLIN-2026', verifiedBy: 'cpa-1', verifiedAt: '2026-06-10' },
        },
        { attribute: 'supplyKind', value: 'services' },
      ],
    }, {}, [], '2026-06-15');
    const applied2026 = evaluateRules(pack.rules, verified2026, { date: '2026-06-15', scope: 'line' });
    assert.equal(applied2026.applied.length, 1);
    const eff2026 = applied2026.applied[0].rule.effect;
    assert.equal(eff2026.kind, 'il-foreign-resident-service');
    if (eff2026.kind === 'il-foreign-resident-service') {
      assert.equal(eff2026.zeroRate, 0);
      assert.equal(eff2026.ordinaryRate, 0.18);
    }

    const verified2024 = composeFacts({
      books: [
        { attribute: 'country', value: 'IL' },
        {
          attribute: 'buyerCountry',
          value: 'US',
          evidence: { kind: 'document', ref: 'REG12A-NYC-2024', verifiedBy: 'cpa-1', verifiedAt: '2024-06-01' },
        },
        { attribute: 'supplyKind', value: 'services' },
      ],
    }, {}, [], '2024-06-15');
    const applied2024 = evaluateRules(pack.rules, verified2024, { date: '2024-06-15', scope: 'line' });
    assert.equal(applied2024.applied.length, 1);
    const eff2024 = applied2024.applied[0].rule.effect;
    assert.equal(eff2024.kind, 'il-foreign-resident-service');
    if (eff2024.kind === 'il-foreign-resident-service') {
      assert.equal(eff2024.ordinaryRate, 0.17);
    }
  });
});

describe('A-164: Worked §30(a)(5), §30(c) & Reg. §12A figures in ILS, JPY, and KWD', () => {
  it('ILS (2 dec): ₪50,000 qualifying = 0 VAT; Israeli co-beneficiary in 2026 = ₪9,000 (18%); Israeli asset in 2024 = ₪8,500 (17%)', () => {
    const qualifying = evaluateIlForeignResidentService({
      date: '2026-06-15',
      netAmountMinor: 5_000_000,
      currency: 'ILS',
      buyerCountry: 'DE',
      hasWrittenAgreement: true,
      hasForeignPaymentDocs: true,
    });
    assert.equal(qualifying.status, 'calculation');
    assert.equal(qualifying.eligibleForZeroRate, true);
    assert.equal(qualifying.treatment, 'zero_rated');
    assert.equal(qualifying.appliedRate, 0);
    assert.equal(qualifying.vatMinor, 0);
    assert.equal(qualifying.grossMinor, 5_000_000);

    const israeliBeneficiary = evaluateIlForeignResidentService({
      date: '2026-06-15',
      netAmountMinor: 5_000_000,
      currency: 'ILS',
      buyerCountry: 'DE',
      hasIsraeliBeneficiary: true,
      hasWrittenAgreement: true,
      hasForeignPaymentDocs: true,
    });
    assert.equal(israeliBeneficiary.eligibleForZeroRate, false);
    assert.equal(israeliBeneficiary.treatment, 'standard');
    assert.equal(israeliBeneficiary.appliedRate, 0.18);
    assert.equal(israeliBeneficiary.vatMinor, 900_000); // ₪9,000.00
    assert.equal(israeliBeneficiary.grossMinor, 5_900_000); // ₪59,000.00
    assert.match(israeliBeneficiary.disqualifyingReasons[0], /30\(a\)\(5\)/);

    const assetInIsrael2024 = evaluateIlForeignResidentService({
      date: '2024-09-10',
      netAmountMinor: 5_000_000,
      currency: 'ILS',
      buyerCountry: 'US',
      tiesToAssetInIsrael: true,
      hasWrittenAgreement: true,
      hasForeignPaymentDocs: true,
    });
    assert.equal(assetInIsrael2024.eligibleForZeroRate, false);
    assert.equal(assetInIsrael2024.appliedRate, 0.17);
    assert.equal(assetInIsrael2024.vatMinor, 850_000); // ₪8,500.00
    assert.equal(assetInIsrael2024.grossMinor, 5_850_000); // ₪58,500.00
  });

  it('JPY (0 dec: ¥800,000 -> ¥0 vs ¥144,000) and KWD (3 dec: KWD 1,250.000 -> 0 vs KWD 225.000) + CSV review', () => {
    const jpyOk = evaluateIlForeignResidentService({
      date: '2026-07-01',
      netAmountMinor: 800_000,
      currency: 'JPY',
      buyerCountry: 'JP',
      hasWrittenAgreement: true,
      hasForeignPaymentDocs: true,
    });
    assert.equal(jpyOk.vatMinor, 0);
    assert.equal(jpyOk.grossMinor, 800_000);

    const jpyMissing12A = evaluateIlForeignResidentService({
      date: '2026-07-01',
      netAmountMinor: 800_000,
      currency: 'JPY',
      buyerCountry: 'JP',
      hasWrittenAgreement: false,
      hasForeignPaymentDocs: true,
    });
    assert.equal(jpyMissing12A.eligibleForZeroRate, false);
    assert.equal(jpyMissing12A.vatMinor, 144_000); // ¥144,000
    assert.equal(jpyMissing12A.grossMinor, 944_000);
    assert.match(jpyMissing12A.missingReg12ADocs[0], /12A/);

    const kwdManagedInIl = evaluateIlForeignResidentService({
      date: '2026-07-01',
      netAmountMinor: 1_250_000,
      currency: 'KWD',
      buyerCountry: 'KW',
      isManagedOutsideIsrael: false,
      hasWrittenAgreement: true,
      hasForeignPaymentDocs: true,
    });
    assert.equal(kwdManagedInIl.eligibleForZeroRate, false);
    assert.equal(kwdManagedInIl.vatMinor, 225_000); // KWD 225.000
    assert.equal(kwdManagedInIl.grossMinor, 1_475_000); // KWD 1,475.000
    assert.match(kwdManagedInIl.disqualifyingReasons[0], /30\(c\)/);

    const reviewRows = foreignResidentInvoicesReview({
      from: '2026-01-01',
      to: '2026-12-31',
      customers: [
        { id: 'c-jp', name: 'Tokyo Tech KK', metadata: { taxPlace: { country: 'JP' } } },
        { id: 'c-kw', name: 'Kuwait Advisory Co', metadata: { taxPlace: { country: 'KW' } } },
      ],
      invoices: [
        { id: 'inv-jp', invoiceNumber: 'INV-JP-1', customerId: 'c-jp', date: '2026-07-01', status: 'sent', currency: 'JPY', amountCents: 800_000, taxAmountCents: 0 },
        {
          id: 'inv-kw',
          invoiceNumber: 'INV-KW-1',
          customerId: 'c-kw',
          date: '2026-07-02',
          status: 'sent',
          currency: 'KWD',
          amountCents: 1_250_000,
          taxAmountCents: 0,
          metadata: { ilSection30a5: { hasIsraeliBeneficiary: true } },
        },
      ],
    });
    assert.equal(reviewRows.length, 2);
    assert.equal(reviewRows[0].eligibleForZeroRate, true);
    assert.equal(reviewRows[0].fallbackVatMinor, 144_000);
    assert.equal(reviewRows[1].eligibleForZeroRate, false);
    assert.equal(reviewRows[1].fallbackVatMinor, 225_000);

    const csv = foreignResidentInvoicesCsvRows(reviewRows);
    assert.equal(csv[0][5], 800_000); // JPY net major = 800000
    assert.equal(csv[0][9], 144_000); // JPY fallback VAT major = 144000
    assert.equal(csv[1][5], 1_250); // KWD net major = 1250
    assert.equal(csv[1][9], 225); // KWD fallback VAT major = 225
  });
});

describe('A-164: Invoice TaxExemptionNotice §30(a)(5) / Reg. §12A interactive checklist', () => {
  it('applies 0% zero-rated when qualifying and switches to 18% standard when an Israeli beneficiary is checked', () => {
    const ws = setComponentWorkspace('owner');
    const profiles: TaxProfiles = {
      books: {
        name: 'Tel Aviv SaaS Ltd',
        place: { country: 'IL', city: 'Tel Aviv' },
        registrations: [{ kind: 'vat', number: '515999001', place: { country: 'IL' }, validFrom: '2020-01-01' }],
      },
    };
    useAuthStore.setState({ workspaces: [{ ...ws, taxProfiles: profiles }] });

    const applied: Array<[number, string | undefined]> = [];
    render(
      <TaxExemptionNotice
        customer={{ id: 'c-de', name: 'Berlin Cloud GmbH', metadata: { taxPlace: { country: 'DE' } } }}
        date="2026-06-15"
        charging
        onNoTax={() => undefined}
        currentRate={0.18}
        currentTreatment="standard"
        salesTreatments={['standard', 'exempt', 'zero_rated']}
        onUseRate={(rate, treatment) => applied.push([rate, treatment])}
      />,
    );

    assert.ok(screen.getByText(/Check §30\(a\)\(5\) \/ Reg\. §12A zero-rating/i));
    fireEvent.click(screen.getByRole('button', { name: /Apply 0% zero-rated/i }));
    assert.deepEqual(applied.at(-1), [0, 'zero_rated']);

    fireEvent.click(screen.getByLabelText(/An Israeli resident in Israel also benefits/i));
    assert.ok(screen.getByText(/§30\(a\)\(5\) zero-rating blocked/i));
    fireEvent.click(screen.getByRole('button', { name: /Apply standard 18%/i }));
    assert.deepEqual(applied.at(-1), [0.18, undefined]);
  });
});
