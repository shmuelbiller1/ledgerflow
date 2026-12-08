/**
 * C-55: One honest capability table for every tax screen and export (`calculation`, `reviewed`,
 * `filing-ready`), plus C-60's declared-vs-verified fact summary over tax profiles and the directly
 * kept facts (`workspaces.factSources`).
 *
 * Today every tax screen and export in LedgerFlow is `'calculation'` — figures come from saved
 * workspace records and must be checked with an accountant before filing with any tax authority.
 */
import { isVerified, type Fact, type FactSources } from '../rules/facts';
import { profileFacts } from '../rules/fromTaxProfiles';
import type { TaxProfiles } from './profile';

export type TaxCapabilityLevel = 'calculation' | 'reviewed' | 'filing-ready';

export interface TaxCapabilityCopy {
  badgeEn: string;
  badgeHe: string;
  summaryEn: string;
  summaryHe: string;
}

export const TAX_CAPABILITY_COPY: Readonly<Record<TaxCapabilityLevel, TaxCapabilityCopy>> = {
  calculation: {
    badgeEn: 'Calculation only',
    badgeHe: 'חישוב בלבד',
    summaryEn: 'Calculation only — check these figures with an accountant before filing with a tax authority.',
    summaryHe: 'חישוב בלבד — יש לבדוק את הסכומים מול רואה חשבון לפני הגשה לרשות המס.',
  },
  reviewed: {
    badgeEn: 'Reviewed by an accountant',
    badgeHe: 'נבדק בידי רואה חשבון',
    summaryEn: 'Reviewed by an accountant — confirm no entries changed since review before filing.',
    summaryHe: 'נבדק בידי רואה חשבון — ודאו שלא בוצעו שינויים מאז הבדיקה לפני ההגשה.',
  },
  'filing-ready': {
    badgeEn: 'Filing-ready',
    badgeHe: 'מוכן להגשה',
    summaryEn: 'Filing-ready — validated against the authority format for this period.',
    summaryHe: 'מוכן להגשה — אומת מול מבנה הדיווח של רשות המס לתקופה זו.',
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

export function taxCapabilityCsvValue(screenId: string, language: 'en' | 'he' = 'en'): string {
  const copy = taxCapabilityCopy(screenId);
  return language === 'he' ? copy.badgeHe : copy.badgeEn;
}

export interface DeclaredFactsSummary {
  totalFacts: number;
  declaredCount: number;
  verifiedCount: number;
  hasUnverified: boolean;
}

/**
 * C-60: Counts declared vs verified facts across the workspace's tax profiles (`books` and `labels`)
 * and the facts kept directly (`workspaces.factSources`, C-56's Settings → Facts). Profile facts are
 * born declared, so a profile fact is only counted as declared when no directly-kept fact states the
 * same attribute and value: verifying it on the Facts screen is what lowers this count, which is the
 * banner's whole point. Tax reports and rule outcomes disclose when they still rely on facts nobody
 * has checked.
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
