import { taxWords } from '../../../../locales/areas/tax-words';
/**
 * A-55 (PLAN): US sales-tax exemption certificate **types** and the two multistate forms — dated
 * rows with official sources — plus the type vocabulary the customer certificate (T-05) carries.
 *
 * What this is: the kinds of exemption a certificate can claim (resale, manufacturing, nonprofit,
 * government, agricultural, educational), the Streamlined Sales Tax multistate exemption certificate
 * and which states are its full member states, and the MTC's Uniform Sales & Use Tax Resale
 * Certificate with the pointer to the MTC's own accepting-states list.
 * What it is not: a per-state acceptance table for every type. Each state issues its own forms,
 * names its own types and accepts other states' and multistate forms on its own terms; where this
 * file does not state an answer, the state's own instructions govern and `certificateAcceptance`
 * says so instead of guessing. Nothing here exempts a document: the invoice's tax code decides, as
 * always (T-05).
 */

export type UsExemptionCertificateType =
  | 'resale'
  | 'manufacturing'
  | 'nonprofit'
  | 'government'
  | 'agricultural'
  | 'educational'
  | 'sst-multistate'
  | 'mtc-uniform-resale';

export interface ExemptionCertificateTypeRow {
  id: UsExemptionCertificateType;
  name: string;
  /** what the certificate claims, in plain words */
  whatItClaims: string;
  /** who issues or publishes the form */
  issuer: string;
  validFrom: string;
  source: { authority: string; url: string; retrieved: string };
  note?: string;
}

const CHECKED = '2026-10-13';
const SST = { authority: 'Streamlined Sales Tax Governing Board', url: 'https://www.streamlinedsalestax.org/', retrieved: CHECKED };
const MTC = { authority: 'Multistate Tax Commission', url: 'https://www.mtc.gov/resources/uniform-sales-use-tax-resale-certificate/', retrieved: CHECKED };

export const US_EXEMPTION_CERTIFICATE_TYPES: ExemptionCertificateTypeRow[] = [
  {
    id: 'resale', get name() { return taxWords.t('usExemptionCertificates.resale'); }, validFrom: '2000-01-01', get issuer() { return taxWords.t('usExemptionCertificates.eachStatesOwnRevenueDepartment'); },
    get whatItClaims() { return taxWords.t('usExemptionCertificates.buyerHoldsGoodsResaleSo'); },
    source: MTC,
    get note() { return taxWords.t('usExemptionCertificates.formItsWordingStatesOwn'); },
  },
  {
    id: 'manufacturing', get name() { return taxWords.t('usExemptionCertificates.manufacturingRawMaterials'); }, validFrom: '2000-01-01', get issuer() { return taxWords.t('usExemptionCertificates.eachStatesOwnRevenueDepartment'); },
    get whatItClaims() { return taxWords.t('usExemptionCertificates.goodsBecomeIngredientComponentManufactured'); },
    source: MTC,
    get note() { return taxWords.t('usExemptionCertificates.whichPurchasesQualifyCertificateProves'); },
  },
  {
    id: 'nonprofit', get name() { return taxWords.t('usExemptionCertificates.nonprofitCharitableOrganisation'); }, validFrom: '2000-01-01', get issuer() { return taxWords.t('usExemptionCertificates.eachStatesOwnRevenueDepartment'); },
    get whatItClaims() { return taxWords.t('usExemptionCertificates.buyerExemptOrganisationMostStates'); },
    source: MTC,
    get note() { return taxWords.t('usExemptionCertificates.federalDeterminationLetterAloneDoes'); },
  },
  {
    id: 'government', get name() { return taxWords.t('usExemptionCertificates.governmentBody'); }, validFrom: '2000-01-01', get issuer() { return taxWords.t('usExemptionCertificates.eachStatesOwnRevenueDepartment'); },
    get whatItClaims() { return taxWords.t('usExemptionCertificates.buyerFederalStateLocalGovernment'); },
    source: MTC,
  },
  {
    id: 'agricultural', get name() { return taxWords.t('usExemptionCertificates.agriculturalFarming'); }, validFrom: '2000-01-01', get issuer() { return taxWords.t('usExemptionCertificates.eachStatesOwnRevenueDepartment'); },
    get whatItClaims() { return taxWords.t('usExemptionCertificates.goodsUsedAgriculturalProductionWhich'); },
    source: MTC,
  },
  {
    id: 'educational', get name() { return taxWords.t('usExemptionCertificates.educationalInstitution'); }, validFrom: '2000-01-01', get issuer() { return taxWords.t('usExemptionCertificates.eachStatesOwnRevenueDepartment'); },
    get whatItClaims() { return taxWords.t('usExemptionCertificates.buyerSchoolEducationalInstitutionWhose'); },
    source: MTC,
  },
  {
    id: 'sst-multistate', get name() { return taxWords.t('usExemptionCertificates.sstMultistateExemptionCertificate'); }, validFrom: '2010-01-01', issuer: 'Streamlined Sales Tax Governing Board',
    get whatItClaims() { return taxWords.t('usExemptionCertificates.oneFormBuyerRegisteredUnder'); },
    source: SST,
    get note() { return taxWords.t('usExemptionCertificates.buyersRegisteredThroughSstSstrs'); },
  },
  {
    id: 'mtc-uniform-resale', get name() { return taxWords.t('usExemptionCertificates.mtcUniformSalesUseTax'); }, validFrom: '2000-01-01', issuer: 'Multistate Tax Commission',
    get whatItClaims() { return taxWords.t('usExemptionCertificates.oneResaleFormManyStates'); },
    source: MTC,
    get note() { return taxWords.t('usExemptionCertificates.acceptingStatesListMaintainedMtc'); },
  },
];

/**
 * The full member states of the Streamlined Sales Tax agreement, whose sellers accept the SST
 * multistate exemption certificate. Membership changes; the governing board's own list governs and
 * this row set is asserted from 2010-01-01 with the check date on it.
 *
 * The 23 full members per the Governing Board FAQ are AR, GA, IN, IA, KS, KY, MI, MN, NE, NV, NJ,
 * NC, ND, OH, OK, RI, SD, UT, VT, WA, WV, WI and WY. Louisiana and Mississippi are not members;
 * Tennessee is the only associate member (see `SST_ASSOCIATE_STATES`), so it is not listed here.
 */
export const SST_MEMBER_STATES: string[] = [
  'AR', 'GA', 'IN', 'IA', 'KS', 'KY', 'MI', 'MN', 'NE', 'NV', 'NJ',
  'NC', 'ND', 'OH', 'OK', 'RI', 'SD', 'UT', 'VT', 'WA', 'WV', 'WI', 'WY',
];

/**
 * Associate members of the Streamlined Sales Tax agreement. They participate on the board's own
 * (associate) terms and are not part of the full-member list above, but their sellers accept the
 * SST multistate exemption certificate in the same way.
 */
export const SST_ASSOCIATE_STATES: string[] = ['TN'];

export const SST_MEMBER_ROW = { validFrom: '2010-01-01', ...SST };

export type CertificateAcceptance = 'sst-member' | 'see-mtc-list' | 'own-form-only';

/**
 * What this file can honestly say about one state: SST full members and the associate member accept
 * the SST multistate certificate; every other sales-tax state gets the MTC pointer (its own
 * instructions list what it accepts); the five no-sales-tax states have no state exemption
 * certificate of their own here.
 */
export function certificateAcceptance(state: string): CertificateAcceptance {
  const code = (state || '').toUpperCase();
  if (SST_MEMBER_STATES.includes(code) || SST_ASSOCIATE_STATES.includes(code)) return 'sst-member';
  if (['AK', 'DE', 'MT', 'NH', 'OR'].includes(code)) return 'own-form-only';
  return 'see-mtc-list';
}

export const CERTIFICATE_TYPE_IDS: UsExemptionCertificateType[] = /* @__PURE__ */ US_EXEMPTION_CERTIFICATE_TYPES.map(row => row.id);

const KNOWN_TYPES: Record<UsExemptionCertificateType, true> = {
  resale: true, manufacturing: true, nonprofit: true, government: true, agricultural: true, educational: true,
  'sst-multistate': true, 'mtc-uniform-resale': true,
};

/** Whether a recorded type is one of ours: the check on its own, for the server, which does not show the rows' words. */
export const isCertificateType = (id: string): id is UsExemptionCertificateType => Object.prototype.hasOwnProperty.call(KNOWN_TYPES, id);

/** The row for a type id. */
export function exemptionCertificateType(id: string | null | undefined): ExemptionCertificateTypeRow | undefined {
  if (!id) return undefined;
  return US_EXEMPTION_CERTIFICATE_TYPES.find(row => row.id === id.toLowerCase());
}

/** The plain name of a recorded type; the raw string when it is not in the vocabulary. */
export function certificateTypeName(id: string | null | undefined): string {
  return exemptionCertificateType(id)?.name || (id || '').trim();
}

/** Structural problems in the table (a bug in this file, not a tax opinion). `types` and `members` are only ever other tables in a test. */
export function exemptionCertificateProblems(
  types: readonly ExemptionCertificateTypeRow[] = US_EXEMPTION_CERTIFICATE_TYPES,
  members: readonly string[] = SST_MEMBER_STATES,
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const row of types) {
    if (seen.has(row.id)) problems.push(`${row.id}: duplicate type`);
    seen.add(row.id);
    if (!row.name || !row.whatItClaims) problems.push(`${row.id}: the row needs a name and what it claims`);
    if (!/^https:\/\//.test(row.source.url)) problems.push(`${row.id}: the source must be an https URL`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.validFrom)) problems.push(`${row.id}: validFrom is not a date`);
  }
  if (new Set(members).size !== members.length) problems.push('SST member states contain a duplicate');
  for (const noTax of ['AK', 'DE', 'MT', 'NH', 'OR']) {
    if (members.includes(noTax)) problems.push(`${noTax} has no sales tax but is listed as an SST member`);
  }
  return problems;
}
