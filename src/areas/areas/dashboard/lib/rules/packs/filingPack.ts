/**
 * Filings as rules (PLAN §10, entity-period scope): which returns an entity files for a year,
 * from its facts. A tax treatment that is an election (S corporation) or a recognised exemption
 * needs a verified fact: a label alone never makes an entity file as one. Status 'calculation'.
 */
import { rateRule, where, type FilingEffect, type TaxRulePack } from './shared';
import { taxWords } from '../../../locales/areas/tax-words';

const IRS = (form: string) => ({ authority: 'Internal Revenue Service', url: `https://www.irs.gov/forms-pubs/about-form-${form}`, retrieved: '2026-10-12' });
const ITA = { get authority() { return taxWords.t('ilImportServices.israelTaxAuthority'); }, url: 'https://www.gov.il/he/departments/israel_tax_authority', retrieved: '2026-10-12' };

export function filingPack(): TaxRulePack {
  const filing = (id: string, name: string, when: ReturnType<typeof where>[], effect: FilingEffect, source: { authority: string; url: string; retrieved: string }, requiresVerified?: Array<'taxTreatment' | 'exemptStatus'>) =>
    rateRule<FilingEffect>({ id, name, scope: 'entity-period', when, effect, validFrom: '2000-01-01', source, ...(requiresVerified ? { requiresVerified } : {}) });
  return {
    id: 'filings',
    name: taxWords.t('filingPack.yearlyPeriodicFilingsEntity'),
    rules: [
      filing('us-1120', taxWords.t('filingPack.usCorporationIncomeTaxReturn'), [where('country', ['US']), where('taxTreatment', ['c_corporation'])],
        { kind: 'filing', form: 'Form 1120', frequency: 'yearly', due: taxWords.t('filingPack.15thDay4thMonthAfter') }, IRS('1120')),
      filing('us-1120s', taxWords.t('filingPack.sCorporationIncomeTaxReturn'), [where('country', ['US']), where('taxTreatment', ['s_corporation'])],
        { kind: 'filing', form: 'Form 1120-S', frequency: 'yearly', due: taxWords.t('filingPack.15thDay3rdMonthAfter') }, IRS('1120-s'), ['taxTreatment']),
      filing('us-1065', taxWords.t('filingPack.partnershipReturn'), [where('country', ['US']), where('taxTreatment', ['partnership'])],
        { kind: 'filing', form: 'Form 1065', frequency: 'yearly', due: taxWords.t('filingPack.15thDay3rdMonthAfter') }, IRS('1065')),
      filing('us-990', taxWords.t('filingPack.exemptOrganizationReturn'), [where('country', ['US']), where('exemptStatus', ['recognized_exempt'])],
        { kind: 'filing', form: taxWords.t('filingPack.form990990Ez990'), frequency: 'yearly', due: taxWords.t('filingPack.15thDay5thMonthAfter') }, IRS('990'), ['exemptStatus']),
      filing('il-1214', taxWords.t('filingPack.israeliCompanyAnnualReturn'), [where('country', ['IL']), where('taxTreatment', ['il_company'])],
        { kind: 'filing', form: 'דוח שנתי 1214', frequency: 'yearly', due: taxWords.t('filingPack.31MayAfterTaxYear') }, ITA),
      filing('il-vat-report', taxWords.t('filingPack.israeliPeriodicVatReport'), [where('country', ['IL']), where('taxTreatment', ['il_company', 'il_osek_murshe'])],
        { kind: 'filing', form: 'דוח תקופתי למע"מ', frequency: 'bimonthly', due: taxWords.t('filingPack.15thMonthAfterPeriodMonthly') }, ITA),
      filing('il-patur-declaration', taxWords.t('filingPack.osekPaturYearlyTurnoverDeclaration'), [where('country', ['IL']), where('taxTreatment', ['il_osek_patur'])],
        { kind: 'filing', form: 'הצהרת עוסק פטור', frequency: 'yearly', due: taxWords.t('filingPack.31JanuaryAfterYear') }, ITA),
    ],
    unmapped: [],
  };
}
