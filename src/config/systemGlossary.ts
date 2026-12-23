import { glossaryRows } from '../locales/both/glossary';
import { BRAND } from './brand';
/**
 * Shared localized system glossary used by initial auth/loading screens and lexicon hooks.
 * Kept in its own leaf module so initial bootstrap screens do not pull in the full lazy
 * route registry (`src/config/registry.tsx`) or bilingual screen-help catalogs.
 */
export const SYSTEM_GLOSSARY: Record<string, Record<string, string>> = {
  'dashboard.welcome.title': glossaryRows['systemGlossary.dashboard.welcome.title'],
  'dashboard.welcome.subtitle': glossaryRows['systemGlossary.dashboard.welcome.subtitle'],
  'dashboard.onboarding.step1.title': glossaryRows['systemGlossary.dashboard.onboarding.step1.title'],
  'dashboard.onboarding.step1.desc': glossaryRows['systemGlossary.dashboard.onboarding.step1.desc'],
  'dashboard.onboarding.step2.title': glossaryRows['systemGlossary.dashboard.onboarding.step2.title'],
  'dashboard.onboarding.step2.desc': glossaryRows['systemGlossary.dashboard.onboarding.step2.desc'],
  'dashboard.onboarding.step3.title': glossaryRows['systemGlossary.dashboard.onboarding.step3.title'],
  'dashboard.onboarding.step3.desc': glossaryRows['systemGlossary.dashboard.onboarding.step3.desc'],
  appName: { en: BRAND.name, he: BRAND.nameHe },
  overview: glossaryRows['systemGlossary.overview'],
  transactions: glossaryRows['systemGlossary.transactions'],
  generalLedger: glossaryRows['systemGlossary.generalLedger'],
  trialBalance: glossaryRows['systemGlossary.trialBalance'],
  profitAndLoss: glossaryRows['systemGlossary.profitAndLoss'],
  balanceSheet: glossaryRows['systemGlossary.balanceSheet'],
  reconciliation: glossaryRows['systemGlossary.reconciliation'],
  settings: glossaryRows['systemGlossary.settings'],
  budget: glossaryRows['systemGlossary.budget'],
  secureAuthentication: glossaryRows['systemGlossary.secureAuthentication'],
  loginWithGoogle: glossaryRows['systemGlossary.loginWithGoogle'],
  connectingSecureVault: glossaryRows['systemGlossary.connectingSecureVault'],
  professionalFinancialManagement: glossaryRows['systemGlossary.professionalFinancialManagement']
};
