/**
 * A-43: Israel's default withholding-at-source rates (A-43's table in `src/areas/tax/domain/tax/ilWithholdingDefaults.ts`)
 * as rules. A row that answers a payment a business makes to a vendor becomes a rule over the facts
 * a payment carries (the country, the payment type and where the payee resides); the payments this
 * table documents but does not answer for a vendor — a shareholder dividend, a wage, a resident
 * royalty — are reported under `unmapped` with the reason, never dropped.
 *
 * The rules are content: `evaluateRules` decides, and the payee's own approval (evidence a rule cannot
 * invent) always replaces the default — that is why a row says so in its note and the screens read
 * `suggestedWithholdingRate`, which prefers the approval.
 */
import { IL_WITHHOLDING_DEFAULTS, type IlWithholdingDefaultRow } from '../../../areas/tax/domain/tax/ilWithholdingDefaults';
import { rateRule, where, type TaxRulePack, type UnmappedRow } from './shared';
import { taxWords } from '../../../locales/areas/tax-words';

export function ilWithholdingPack(): TaxRulePack {
  const unmapped: UnmappedRow[] = [];
  const rules = IL_WITHHOLDING_DEFAULTS.flatMap(row => {
    if (!row.vendorPayment) {
      unmapped.push({
        row: `${row.paymentType} ${row.residence}${row.payeeKind ? ` ${row.payeeKind}` : ''}`,
        reason: taxWords.t('ilWithholdingPack.notPaymentBusinessMakesVendor'),
      });
      return [];
    }
    return [rateRule({
      id: row.id,
      name: ruleName(row),
      scope: 'document',
      when: [where('country', ['IL']), where('paymentType', [row.paymentType]), where('payeeResidence', [factResidence(row.residence)])],
      effect: {
        kind: 'withholding-default',
        paymentType: row.paymentType,
        residence: row.residence,
        ratePercent: row.ratePercent,
        base: row.base,
        note: row.note,
      },
      validFrom: row.validFrom,
      ...(row.validTo ? { validTo: row.validTo } : {}),
      source: row.source,
    })];
  });
  // the payments the table names but leaves to a person: the pack says so instead of staying silent
  unmapped.push(
    { row: taxWords.t('ilWithholdingPack.royaltyIsrael'), reason: taxWords.t('ilWithholdingPack.noDefaultRateEstablishedRoyalty') },
    { row: 'wage', reason: taxWords.t('ilWithholdingPack.wageWithheldBracketsEmployeesOwn') },
    { row: taxWords.t('ilWithholdingPack.exemptBodies'), reason: taxWords.t('ilWithholdingPack.regulationsExemptPaymentsBodiesSchedule') },
  );
  return { id: 'il-withholding-defaults', name: taxWords.t('ilWithholdingPack.israelWithholdingSourceDefaultRates'), rules, unmapped };
}

/** The rule as the screen names it: the rate, what is paid and who is paid. */
function ruleName(row: IlWithholdingDefaultRow): string {
  const percent = row.ratePercent, abroad = row.residence === 'foreign';
  switch (row.paymentType) {
    case 'services-or-assets': return abroad ? taxWords.t('ilWithholdingPack.israelWithholdingPaymentsServicesAssets', { percent }) : taxWords.t('ilWithholdingPack.israelWithholdingPaymentsServicesAssets2', { percent });
    case 'rent-expense': return abroad ? taxWords.t('ilWithholdingPack.israelWithholdingRentClaimedAs', { percent }) : taxWords.t('ilWithholdingPack.israelWithholdingRentClaimedAs2', { percent });
    case 'interest': return abroad ? taxWords.t('ilWithholdingPack.israelWithholdingInterestForeignResident', { percent }) : taxWords.t('ilWithholdingPack.israelWithholdingInterest', { percent });
    case 'royalty': return abroad ? taxWords.t('ilWithholdingPack.israelWithholdingRoyaltiesForeignResident', { percent }) : taxWords.t('ilWithholdingPack.israelWithholdingRoyalties', { percent });
    case 'dividend': return abroad ? taxWords.t('ilWithholdingPack.israelWithholdingDividendsForeignResident', { percent }) : taxWords.t('ilWithholdingPack.israelWithholdingDividends', { percent });
    default: return abroad ? taxWords.t('ilWithholdingPack.israelWithholdingWagesForeignResident', { percent }) : taxWords.t('ilWithholdingPack.israelWithholdingWages', { percent });
  }
}

const factResidence = (residence: 'israel' | 'foreign') => (residence === 'israel' ? 'IL' : 'foreign');
