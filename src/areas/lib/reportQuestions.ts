/**
 * EU-F3: the everyday question each main report answers, shown beside its name and found by the report search, so
 * "did I make money?" leads to Profit & Loss without knowing the word.
 */
import { reportHelpRows } from '../locales/both/report-help';
import type { Language } from '../locales/config';
export const REPORT_QUESTIONS: Readonly<Record<string, Partial<Record<Language, string>> & { en: string; he: string }>> = {
  pnl: reportHelpRows['reportQuestions.pnl'],
  'balance-sheet': reportHelpRows['reportQuestions.balance-sheet'],
  'cash-flow': reportHelpRows['reportQuestions.cash-flow'],
  'ar-aging': reportHelpRows['reportQuestions.ar-aging'],
  'ap-aging': reportHelpRows['reportQuestions.ap-aging'],
  'budget-actual': reportHelpRows['reportQuestions.budget-actual'],
  'general-ledger': reportHelpRows['reportQuestions.general-ledger'],
  'customer-balance-summary': reportHelpRows['reportQuestions.customer-balance-summary'],
  'vendor-balance-summary': reportHelpRows['reportQuestions.vendor-balance-summary'],
  'sales-trends': reportHelpRows['reportQuestions.sales-trends'],
  'gross-profit-by-customer': reportHelpRows['reportQuestions.gross-profit-by-customer'],
  compare: reportHelpRows['reportQuestions.compare'],
  'tax-returns-by-registration': reportHelpRows['reportQuestions.tax-returns-by-registration'],
  'sales-tax-by-place': reportHelpRows['reportQuestions.sales-tax-by-place'],
  'rule-outcomes': reportHelpRows['reportQuestions.rule-outcomes'],
  'il-allocation-numbers': reportHelpRows['reportQuestions.il-allocation-numbers'],
};

/** The question in this language, or "" for a report without one. */
export const reportQuestion = (id: string, language: Language = 'en') => REPORT_QUESTIONS[id]?.[language] || REPORT_QUESTIONS[id]?.en || '';
