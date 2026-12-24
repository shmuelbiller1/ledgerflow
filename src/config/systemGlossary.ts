import { systemGlossaryRows } from '../locales/both/system-glossary';
import { BRAND } from './brand';
/**
 * Shared localized system glossary used by initial auth/loading screens and lexicon hooks.
 * Kept in its own leaf module so initial bootstrap screens do not pull in the full lazy
 * route registry (`src/config/registry.tsx`) or bilingual screen-help catalogs.
 */
export const SYSTEM_GLOSSARY: Record<string, Record<string, string>> = {
  'dashboard.welcome.title': systemGlossaryRows['systemGlossary.dashboard.welcome.title'],
  'dashboard.welcome.subtitle': systemGlossaryRows['systemGlossary.dashboard.welcome.subtitle'],
  'dashboard.onboarding.step1.title': systemGlossaryRows['systemGlossary.dashboard.onboarding.step1.title'],
  'dashboard.onboarding.step1.desc': systemGlossaryRows['systemGlossary.dashboard.onboarding.step1.desc'],
  'dashboard.onboarding.step2.title': systemGlossaryRows['systemGlossary.dashboard.onboarding.step2.title'],
  'dashboard.onboarding.step2.desc': systemGlossaryRows['systemGlossary.dashboard.onboarding.step2.desc'],
  'dashboard.onboarding.step3.title': systemGlossaryRows['systemGlossary.dashboard.onboarding.step3.title'],
  'dashboard.onboarding.step3.desc': systemGlossaryRows['systemGlossary.dashboard.onboarding.step3.desc'],
  appName: { en: BRAND.name, he: BRAND.nameHe },
  overview: systemGlossaryRows['systemGlossary.overview'],
  transactions: systemGlossaryRows['systemGlossary.transactions'],
  generalLedger: systemGlossaryRows['systemGlossary.generalLedger'],
  trialBalance: systemGlossaryRows['systemGlossary.trialBalance'],
  profitAndLoss: systemGlossaryRows['systemGlossary.profitAndLoss'],
  balanceSheet: systemGlossaryRows['systemGlossary.balanceSheet'],
  reconciliation: systemGlossaryRows['systemGlossary.reconciliation'],
  settings: systemGlossaryRows['systemGlossary.settings'],
  budget: systemGlossaryRows['systemGlossary.budget'],
  secureAuthentication: systemGlossaryRows['systemGlossary.secureAuthentication'],
  loginWithGoogle: systemGlossaryRows['systemGlossary.loginWithGoogle'],
  connectingSecureVault: systemGlossaryRows['systemGlossary.connectingSecureVault'],
  professionalFinancialManagement: systemGlossaryRows['systemGlossary.professionalFinancialManagement']
};
