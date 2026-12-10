/**
 * A-164: Israel VAT zero-rating on services rendered to a foreign resident (תושב חוץ) —
 * Value Added Tax Law, 5736-1975, §30(a)(5) & §30(c), and Value Added Tax Regulations,
 * 5736-1976, Reg. §12A.
 *
 * All outputs carry `status: 'calculation'` (never a filing-ready legal conclusion):
 *  - Zero-rating (0%, `zero_rated`) applies ONLY when:
 *      1. Recipient is a foreign resident (`תושב חוץ` under §30(c): non-IL country and, for a body
 *         corporate, not managed/operated in Israel);
 *      2. No Israeli resident also directly benefits from the service in Israel (§30(a)(5) proviso —
 *         סייג נהנה ישראלי);
 *      3. The service is NOT rendered in respect of an asset situated in Israel (§30(a)(5));
 *      4. The service is NOT a tourism supply governed separately by §30(a)(8);
 *      5. VAT Reg. §12A documentation (written agreement naming the foreign resident & foreign
 *         address, plus consideration/foreign-resident documentation) is kept.
 *  - When any condition fails, the supply falls back to `IL_VAT_STANDARD` in force on `date`
 *    (17% through 2024-12-31, 18% from 2025-01-01 — read from `ilVatRates.ts`, never duplicated).
 *
 * Pure; integer minor-unit arithmetic across 0-, 2-, and 3-decimal currencies (`currencyDigits`).
 */
import { minorToMajor } from '../currencyMinorUnits';
import {
  rateRule,
  slug,
  where,
  type ForeignResidentServicesEffect,
  type TaxRulePack,
} from '../rules/packs/shared';
import type { TaxPlace } from './profile';
import { IL_VAT_STANDARD, rateOn } from './ilVatRates';

const ITA_SOURCE = {
  authority: 'Israel Tax Authority — VAT Law 5736-1975 §30(a)(5), §30(c) & VAT Reg. §12A',
  url: 'https://www.gov.il/he/departments/israel_tax_authority',
  retrieved: '2026-12-04',
};

const EXCLUSION_RULES = [
  '§30(a)(5) proviso (סייג נהנה ישראלי): disqualified if the service is actually rendered, in addition to the foreign resident, to an Israeli resident in Israel',
  '§30(a)(5) asset exclusion: disqualified if the service is rendered in respect of an asset situated in Israel',
  '§30(c) corporate residence test: a body corporate whose business is controlled and managed in Israel, or registered/operating through a permanent Israeli activity, is not a foreign resident for §30(a)(5)',
  '§30(a)(8) carve-out: hospitality, car hire, and other inbound tourism services follow §30(a)(8) rather than §30(a)(5)',
];

const REG_12A_DOCS = [
  'Reg. §12A(a): written agreement or order naming the foreign resident, their foreign address, and the nature of the service',
  'Reg. §12A(a)-(b): payment documentation and foreign-resident declaration showing no disqualifying Israeli beneficiary or Israeli asset',
];

/* ------------------------------------------------------------------ rule pack */

export function ilForeignResidentServicesPack(): TaxRulePack {
  const rules = IL_VAT_STANDARD.map(dated =>
    rateRule<ForeignResidentServicesEffect>({
      id: `il-foreign-resident-services-${slug(dated.validFrom)}`,
      name: `Israel: §30(a)(5) zero-rating on services to a foreign resident (fallback ${(dated.rate * 100).toFixed(0)}%)`,
      scope: 'line',
      when: [
        where('country', ['IL']),
        { attribute: 'buyerCountry', op: 'exists' },
        { attribute: 'buyerCountry', op: 'notIn', values: ['IL'] },
        where('supplyKind', ['services']),
      ],
      requiresVerified: ['buyerCountry'],
      effect: {
        kind: 'il-foreign-resident-service',
        zeroRate: 0,
        ordinaryRate: dated.rate,
        basis: 'VAT Law 5736-1975 §30(a)(5) & §30(c); VAT Regulations 5736-1976 §12A',
        exclusions: EXCLUSION_RULES,
        reg12ADocuments: REG_12A_DOCS,
        note: 'calculation only: 0% applies solely when no Israeli co-beneficiary in Israel exists, no asset in Israel is involved, and Reg. §12A records are held; otherwise standard Israeli VAT applies',
      },
      validFrom: dated.validFrom,
      ...(dated.validTo ? { validTo: dated.validTo } : {}),
      source: ITA_SOURCE,
    }),
  );
  return {
    id: 'il-foreign-resident-services',
    name: 'Israel VAT §30(a)(5) services to foreign residents',
    rules,
    unmapped: [],
  };
}

/* ----------------------------------------------------- per-supply calculation */

export interface IlForeignResidentServiceInput {
  date: string;
  /** Net invoice or line amount in `currency` minor units (agorot, cents, yen, fils). */
  netAmountMinor: number;
  currency?: string;
  /** Buyer's ISO-3166 alpha-2 country code (e.g. 'US', 'DE', 'IL'). */
  buyerCountry?: string | null;
  /** §30(c): false when a foreign-incorporated entity's activity/control is managed in Israel. Defaults to true when abroad. */
  isManagedOutsideIsrael?: boolean;
  /** §30(a)(5) proviso: true if an Israeli resident in Israel also benefits from the service. */
  hasIsraeliBeneficiary?: boolean;
  /** §30(a)(5): true if the service is rendered in respect of an asset situated in Israel. */
  tiesToAssetInIsrael?: boolean;
  /** §30(a)(8): true if the service is a tourism service governed by §30(a)(8) instead of §30(a)(5). */
  isTourismSection30a8?: boolean;
  /** VAT Reg. §12A(a): written contract / order naming the foreign resident & foreign address. */
  hasWrittenAgreement?: boolean;
  /** VAT Reg. §12A(a)-(b): payment trace & foreign-resident confirmation held in the books. */
  hasForeignPaymentDocs?: boolean;
}

export interface IlForeignResidentServiceEvaluation {
  status: 'calculation';
  eligibleForZeroRate: boolean;
  treatment: 'zero_rated' | 'standard';
  appliedRate: number;
  ordinaryRate: number | undefined;
  currency: string;
  netAmountMinor: number;
  vatMinor: number;
  grossMinor: number;
  disqualifyingReasons: string[];
  missingReg12ADocs: string[];
  citations: string[];
  sourceUrl: string;
}

export function evaluateIlForeignResidentService(
  input: IlForeignResidentServiceInput,
): IlForeignResidentServiceEvaluation {
  const currency = (input.currency || 'ILS').trim().toUpperCase() || 'ILS';
  const net = Math.round(input.netAmountMinor);
  const buyerCountry = (input.buyerCountry || '').trim().toUpperCase();
  const dated = /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? rateOn(IL_VAT_STANDARD, input.date) : undefined;
  const ordinaryRate = dated?.rate;

  const disqualifyingReasons: string[] = [];
  const missingReg12ADocs: string[] = [];

  if (!buyerCountry) {
    disqualifyingReasons.push('Buyer country is not recorded; §30(a)(5) requires a verified foreign resident (§30(c)).');
  } else if (buyerCountry === 'IL') {
    disqualifyingReasons.push('Buyer country is Israel (IL); §30(a)(5) applies only to a foreign resident (תושב חוץ).');
  }
  if (input.isManagedOutsideIsrael === false) {
    disqualifyingReasons.push('§30(c): recipient’s business or activity is managed in Israel, so it is not treated as a foreign resident.');
  }
  if (input.hasIsraeliBeneficiary) {
    disqualifyingReasons.push('§30(a)(5) proviso (סייג נהנה ישראלי): an Israeli resident in Israel also benefits from the service.');
  }
  if (input.tiesToAssetInIsrael) {
    disqualifyingReasons.push('§30(a)(5) asset exclusion: the service is rendered in respect of an asset situated in Israel.');
  }
  if (input.isTourismSection30a8) {
    disqualifyingReasons.push('§30(a)(8) carve-out: inbound tourism services are governed by §30(a)(8), not §30(a)(5).');
  }
  if (input.hasWrittenAgreement === false) {
    missingReg12ADocs.push('Reg. §12A(a): written agreement or order naming the foreign resident and foreign address.');
  }
  if (input.hasForeignPaymentDocs === false) {
    missingReg12ADocs.push('Reg. §12A(a)-(b): foreign-resident declaration and payment documentation.');
  }

  const eligible =
    ordinaryRate !== undefined &&
    disqualifyingReasons.length === 0 &&
    missingReg12ADocs.length === 0;

  const appliedRate = eligible ? 0 : (ordinaryRate ?? 0);
  const vatMinor = eligible ? 0 : Math.round(net * appliedRate);

  return {
    status: 'calculation',
    eligibleForZeroRate: eligible,
    treatment: eligible ? 'zero_rated' : 'standard',
    appliedRate,
    ordinaryRate,
    currency,
    netAmountMinor: net,
    vatMinor,
    grossMinor: net + vatMinor,
    disqualifyingReasons,
    missingReg12ADocs,
    citations: ['VAT Law 5736-1975 §30(a)(5)', 'VAT Law 5736-1975 §30(c)', 'VAT Regulations 5736-1976 §12A'],
    sourceUrl: ITA_SOURCE.url,
  };
}

/* ----------------------------------------------------- outbound invoice review */

export interface ForeignResidentInvoice {
  id: string;
  invoiceNumber?: string;
  customerId?: string;
  customerName?: string;
  date: string;
  status?: string;
  currency?: string;
  subtotalCents?: number;
  taxAmountCents?: number;
  amountCents: number;
  workspaceId?: string;
  metadata?: {
    ilSection30a5?: {
      hasIsraeliBeneficiary?: boolean;
      tiesToAssetInIsrael?: boolean;
      isTourismSection30a8?: boolean;
      isManagedOutsideIsrael?: boolean;
      hasWrittenAgreement?: boolean;
      hasForeignPaymentDocs?: boolean;
    };
  };
}

export interface ForeignResidentCustomer {
  id: string;
  name?: string;
  workspaceId?: string;
  metadata?: { taxPlace?: TaxPlace };
}

export interface ForeignResidentInvoiceRow {
  invoiceId: string;
  invoiceNumber: string;
  date: string;
  customerName: string;
  buyerCountry: string;
  currency: string;
  netAmountMinor: number;
  chargedVatMinor: number;
  eligibleForZeroRate: boolean;
  ordinaryRate: number | undefined;
  fallbackVatMinor: number;
  note: string;
}

export function customerCountryOf(customer?: ForeignResidentCustomer | null): string | null {
  const c = customer?.metadata?.taxPlace?.country?.trim().toUpperCase();
  return c || null;
}

export function foreignResidentInvoicesReview(input: {
  invoices: ForeignResidentInvoice[];
  customers: ForeignResidentCustomer[];
  from: string;
  to: string;
  workspaceId?: string;
}): ForeignResidentInvoiceRow[] {
  const byCustomer = new Map<string, ForeignResidentCustomer>();
  for (const c of input.customers) {
    if (input.workspaceId && c.workspaceId && c.workspaceId !== input.workspaceId) continue;
    byCustomer.set(c.id, c);
  }
  const rows: ForeignResidentInvoiceRow[] = [];
  for (const inv of input.invoices) {
    if (input.workspaceId && inv.workspaceId && inv.workspaceId !== input.workspaceId) continue;
    if (inv.status === 'draft' || inv.status === 'void' || inv.status === 'cancelled') continue;
    const date = (inv.date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < input.from || date > input.to) continue;
    const customer = inv.customerId ? byCustomer.get(inv.customerId) : undefined;
    const buyerCountry = customerCountryOf(customer);
    if (!buyerCountry || buyerCountry === 'IL') continue;

    const currency = (inv.currency || 'ILS').trim().toUpperCase() || 'ILS';
    const chargedVat = Math.max(0, Math.round(inv.taxAmountCents || 0));
    const netMinor = inv.subtotalCents !== undefined
      ? Math.round(inv.subtotalCents)
      : Math.max(0, Math.round(inv.amountCents) - chargedVat);
    const flags = inv.metadata?.ilSection30a5 || {};
    const evalResult = evaluateIlForeignResidentService({
      date,
      netAmountMinor: netMinor,
      currency,
      buyerCountry,
      ...flags,
    });
    const fallbackVatMinor = evalResult.ordinaryRate !== undefined
      ? Math.round(netMinor * evalResult.ordinaryRate)
      : 0;
    const reasons = [...evalResult.disqualifyingReasons, ...evalResult.missingReg12ADocs];
    if (evalResult.ordinaryRate === undefined) {
      reasons.push('Ordinary IL VAT rate is unknown for this date; zero-rate eligibility and fallback VAT cannot be established.');
    }
    rows.push({
      invoiceId: inv.id,
      invoiceNumber: inv.invoiceNumber || inv.id,
      date,
      customerName: customer?.name || inv.customerName || '',
      buyerCountry,
      currency,
      netAmountMinor: netMinor,
      chargedVatMinor: chargedVat,
      eligibleForZeroRate: evalResult.eligibleForZeroRate,
      ordinaryRate: evalResult.ordinaryRate,
      fallbackVatMinor,
      note: reasons.length > 0
        ? reasons.join(' ')
        : 'Calculation: meets §30(a)(5) conditions; verify Reg. §12A agreement and payment documentation before zero-rated filing.',
    });
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date) || a.invoiceId.localeCompare(b.invoiceId));
}

export const FOREIGN_RESIDENT_SERVICES_CSV_HEADERS = [
  'Date',
  'Invoice',
  'Customer',
  'Country',
  'Currency',
  'Net amount',
  'Charged VAT',
  'Eligible §30(a)(5)',
  'Ordinary IL rate',
  'Fallback VAT if disqualified',
  'Note',
];

export function foreignResidentInvoicesCsvRows(
  rows: ForeignResidentInvoiceRow[],
): Array<Array<string | number>> {
  return rows.map(r => [
    r.date,
    r.invoiceNumber,
    r.customerName,
    r.buyerCountry,
    r.currency,
    minorToMajor(r.netAmountMinor, r.currency),
    minorToMajor(r.chargedVatMinor, r.currency),
    r.eligibleForZeroRate ? 'yes' : 'no',
    r.ordinaryRate !== undefined ? r.ordinaryRate : '',
    minorToMajor(r.fallbackVatMinor, r.currency),
    r.note,
  ]);
}
