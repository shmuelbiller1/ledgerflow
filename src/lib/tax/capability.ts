/**
 * C-55: One honest capability table for every tax screen and export (`calculation`, `reviewed`,
 * `filing-ready`), plus C-60's declared-vs-verified fact summary from `factSources(taxProfiles)`.
 *
 * Today every tax screen and export in LedgerFlow is `'calculation'` — figures come from saved
 * workspace records and must be checked with an accountant before filing with any tax authority.
 */
import { isVerified, type Fact } from '../rules/facts';
import { factSources } from '../rules/fromTaxProfiles';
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
 * C-60: Counts declared vs verified facts across the workspace's tax profiles (`books` and `labels`).
 * Because Settings → Tax profiles records user-entered profile facts (`source: 'declared'`), tax
 * reports and rule outcomes disclose when they rely on declared facts without verified evidence.
 */
export function summarizeProfileFacts(profiles: TaxProfiles | null | undefined): DeclaredFactsSummary {
  const sources = factSources(profiles);
  const allFacts: Fact[] = [];
  if (sources.books) allFacts.push(...sources.books);
  if (sources.labels) {
    for (const list of Object.values(sources.labels)) allFacts.push(...list);
  }
  let declaredCount = 0;
  let verifiedCount = 0;
  for (const fact of allFacts) {
    if (isVerified(fact)) verifiedCount++;
    else declaredCount++;
  }
  return {
    totalFacts: allFacts.length,
    declaredCount,
    verifiedCount,
    hasUnverified: declaredCount > 0,
  };
}
