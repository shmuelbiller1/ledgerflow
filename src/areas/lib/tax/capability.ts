/**
 * C-55: One honest capability table for every tax screen and export (`calculation`, `reviewed`,
 * `filing-ready`), plus C-60's declared-vs-verified fact summary over tax profiles and the directly
 * kept facts (`workspaces.factSources`).
 *
 * Today every tax screen and export in LedgerFlow is `'calculation'` — figures come from saved
 * workspace records and must be checked with an accountant before filing with any tax authority.
 */
import { taxBothRows } from '../../locales/both/tax-both';
import { isVerified, type Fact, type FactSources } from '../rules/facts';
import { profileFacts } from '../rules/fromTaxProfiles';
import type { TaxProfiles } from '../../areas/tax/domain/tax/profile';
import { localized, type Language } from '../../locales/config';

export type TaxCapabilityLevel = 'calculation' | 'reviewed' | 'filing-ready';

export interface TaxCapabilityCopy {
  badgeEn: string;
  badgeHe: string;
  summaryEn: string;
  summaryHe: string;
}

export const TAX_CAPABILITY_COPY: Readonly<Record<TaxCapabilityLevel, TaxCapabilityCopy>> = {
  calculation: {
    badgeEn: taxBothRows['capability.calculation.badgeEn'].en,
    badgeHe: taxBothRows['capability.calculation.badgeEn'].he,
    summaryEn: taxBothRows['capability.calculation.summaryEn'].en,
    summaryHe: taxBothRows['capability.calculation.summaryEn'].he,
  },
  reviewed: {
    badgeEn: taxBothRows['capability.reviewed.badgeEn'].en,
    badgeHe: taxBothRows['capability.reviewed.badgeEn'].he,
    summaryEn: taxBothRows['capability.reviewed.summaryEn'].en,
    summaryHe: taxBothRows['capability.reviewed.summaryEn'].he,
  },
  'filing-ready': {
    badgeEn: taxBothRows['capability.filing-ready.badgeEn'].en,
    badgeHe: taxBothRows['capability.filing-ready.badgeEn'].he,
    summaryEn: taxBothRows['capability.filing-ready.summaryEn'].en,
    summaryHe: taxBothRows['capability.filing-ready.summaryEn'].he,
  },
};

/** Every tax screen and report ID mapped to its honest capability level today. */
export const TAX_CAPABILITY_TABLE: Readonly<Record<string, TaxCapabilityLevel>> = {
  taxes: 'calculation',
  'tax-liability': 'calculation',
  'tax-returns-by-registration': 'calculation',
  'israel-vat-report': 'calculation',
  'israel-advance-tax': 'calculation',
  'israel-self-employment-ni': 'calculation',
  'form-856': 'calculation',
  'israeli-document-types': 'calculation',
  'il-annual-party-summary': 'calculation',
  'il-month-journey': 'calculation',
  'il-allocation-numbers': 'calculation',
  'us-filing-calendar': 'calculation',
  'us-nexus-watch': 'calculation',
  'us-1099-preview': 'calculation',
  'vendor-1099-readiness': 'calculation',
  'us-quarter-journey': 'calculation',
  'sales-tax-holidays': 'calculation',
  'sales-tax-by-place': 'calculation',
  'use-tax-review': 'calculation',
  'purchases-from-abroad': 'calculation',
  'vendor-withholding': 'calculation',
  'customer-tax-certificates': 'calculation',
  'vendor-tax-records': 'calculation',
  'registration-threshold-watch': 'calculation',
  'entity-filings': 'calculation',
  'tax-code-suggestions': 'calculation',
  'rule-pack-coverage': 'calculation',
  'rule-outcomes': 'calculation',
  'golden-tax-fixtures': 'calculation',
};

export function taxCapabilityFor(screenId: string): TaxCapabilityLevel {
  return TAX_CAPABILITY_TABLE[screenId] ?? 'calculation';
}

export function taxCapabilityCopy(screenId: string): TaxCapabilityCopy {
  return TAX_CAPABILITY_COPY[taxCapabilityFor(screenId)];
}

export function taxCapabilityCsvValue(screenId: string, language: Language = 'en'): string {
  const copy = taxCapabilityCopy(screenId);
  return localized({ en: copy.badgeEn, he: copy.badgeHe }, language);
}

/**
 * C-55: the server PDFs that print tax figures, each with its honest level today. Kept apart from the screen table
 * (TAX_CAPABILITY_TABLE is checked against the screens that show the badge); a PDF reads its line through
 * `taxCapabilityPdfLine`, and `c88-pdf-frame.test.ts` checks every PDF listed here prints it on every page.
 *   - payslip: the income tax, Social Security and Medicare withheld are worked out by LedgerFlow's own estimate.
 */
export const TAX_CAPABILITY_PDF_TABLE: Readonly<Record<'payslip', TaxCapabilityLevel>> = {
  payslip: 'calculation',
};

/** C-55: the capability line a server PDF prints in its footer ("Calculation only — check these figures …"). */
export function taxCapabilityPdfLine(pdfId: keyof typeof TAX_CAPABILITY_PDF_TABLE, language: Language = 'en'): string {
  const copy = TAX_CAPABILITY_COPY[TAX_CAPABILITY_PDF_TABLE[pdfId] ?? 'calculation'];
  return localized({ en: copy.summaryEn, he: copy.summaryHe }, language);
}

export interface DeclaredFactsSummary {
  totalFacts: number;
  declaredCount: number;
  verifiedCount: number;
  hasUnverified: boolean;
}

/**
 * C-60: Counts declared vs verified facts across the workspace's tax profiles (`books` and `labels`)
 * and the facts kept directly (`workspaces.factSources`, C-56's Settings → Facts). A profile fact is
 * counted as declared only when no directly-kept fact states the same attribute and value — the
 * banner's whole point: reports disclose when they still rely on facts nobody has checked.
 */
export function summarizeProfileFacts(
  profiles: TaxProfiles | null | undefined,
  direct?: FactSources | null,
): DeclaredFactsSummary {
  const directKey = (fact: Fact) => `${fact.attribute}|${fact.value}`;
  const holders: Array<{ direct: Fact[]; profile: Fact[] }> = [
    { direct: direct?.books || [], profile: profiles?.books ? profileFacts(profiles.books) : [] },
  ];
  const labelKeys = new Set([...Object.keys(direct?.labels || {}), ...Object.keys(profiles?.labels || {})]);
  for (const key of labelKeys) {
    holders.push({
      direct: direct?.labels?.[key] || [],
      profile: profiles?.labels?.[key] ? profileFacts(profiles.labels[key]) : [],
    });
  }
  let declaredCount = 0;
  let verifiedCount = 0;
  let totalFacts = 0;
  for (const holder of holders) {
    const spoken = new Set(holder.direct.map(directKey));
    for (const fact of holder.direct) {
      totalFacts++;
      if (isVerified(fact)) verifiedCount++;
      else declaredCount++;
    }
    for (const fact of holder.profile) {
      // the direct fact on the same attribute and value speaks for this one — counted above
      if (spoken.has(directKey(fact))) continue;
      totalFacts++;
      if (isVerified(fact)) verifiedCount++;
      else declaredCount++;
    }
  }
  return {
    totalFacts,
    declaredCount,
    verifiedCount,
    hasUnverified: declaredCount > 0,
  };
}
