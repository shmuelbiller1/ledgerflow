/**
 * The banking area's server entry: what other areas may use of the banking server code.
 */
export { findBankLineMatches } from './server/bankLineMatchService';
export type { AskReason, BankLineMatch } from './domain/bankLineMatches';
export type { RuledBankLine } from './domain/bankLineRules';
