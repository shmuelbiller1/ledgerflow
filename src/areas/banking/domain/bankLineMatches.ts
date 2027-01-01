/**
 * Which open invoice or bill does a waiting bank line pay (docs/PLAN.md §20)? Used by the bank page, the daily list and,
 * later, recording alone, so all three agree.
 *
 * `clear` means one answer only: the same currency, the exact amount still owed, the bank line names the
 * customer or vendor (or the document's number), and nothing else fits. Everything else that has the same amount is `ask`,
 * with every reason. In another currency than the books' the day's rates must be there too, and the document's own rate must
 * be near that of its day (`dayRates.ts`). A wrong `clear` would put money on the wrong record, so each check that cannot be made means `ask`.
 */
import { normalizeSearchText } from '../../../lib/textNormalization';
import type { BankRuleSuggestion } from './bankRules';
import { highestInBooks, rateDoubt, type RateOf } from '../../../lib/dayRates';

export interface WaitingBankLine {
  id: string; date: string; description: string;
  /** as the bank shows it: positive = money in */
  amountCents: number;
  currency: string; accountId?: string;
  bankChange?: string; suggestion?: BankRuleSuggestion | null;
  /** where the line came from: the bank feed or a file */
  source?: string;
  /** its bank is still sending a long history, so the line may yet be corrected or withdrawn */
  stillReading?: boolean;
  /** recorded alone before, and a person took it back */
  undone?: boolean;
}
export interface OpenDocument {
  id: string; kind: 'invoice' | 'bill'; number?: string; partyId?: string; partyName?: string;
  currency: string; dueCents: number; date?: string;
  /** the books' units for one of its own, as the document was recorded */
  exchangeRate?: number;
  /** a bill over the approval limit that nobody approved yet */
  waitsForApproval?: boolean;
}
/** Money an entry already in the books moved on a bank account, for entries no bank line is matched to. */
export interface RecordedMovement { entryId: string; date: string; accountId: string; amountCents: number }
export interface MatchParty { id: string; kind: 'customer' | 'vendor'; name?: string }

export type AskReason = 'severalDocuments' | 'severalLines' | 'notNamed' | 'namesAnother' | 'alreadyRecorded'
  | 'beforeDocument' | 'noRate' | 'rateApart' | 'ruleSaysOther' | 'bankChanged' | 'stillReading' | 'otherSplit' | 'undone' | 'notApproved' | 'tooMany' | 'unmatched';
export interface BankLineMatch {
  line: Pick<WaitingBankLine, 'id' | 'date' | 'description' | 'amountCents' | 'currency' | 'accountId'>;
  documents: OpenDocument[];
  /** the line in the books' currency, at the higher of the two rates; null when a rate is not there */
  homeCents: number | null;
  verdict: 'clear' | 'ask';
  reasons: AskReason[];
}
export interface MatchInput {
  /** the books' currency */
  home: string;
  lines: WaitingBankLine[]; documents: OpenDocument[]; movements: RecordedMovement[]; parties: MatchParty[];
  /** the day's rates, for lines in another currency */
  rateOf?: RateOf;
  /** some rows were not read, so "nothing else fits" cannot be said */
  incomplete?: boolean;
}

/** An entry this close to the bank's date may be the same money. */
export const SAME_MONEY_DAYS = 14;
/** An entry keeps the books' currency, at a rate nobody can know here: this near is the same money. */
const SAME_MONEY_APART = 0.15;
const COMPANY_WORDS = new Set(['inc', 'incorporated', 'llc', 'llp', 'lp', 'ltd', 'limited', 'plc', 'co', 'corp', 'corporation', 'company', 'gmbh', 'ag', 'sa', 'srl', 'bv', 'pty', 'the', 'and', 'of', '\u05d1\u05e2\u05de' /* Ltd in Hebrew */]);
export const wordsOf = (text: string | undefined) => normalizeSearchText(text).replace(/["'\u05f3\u05f4\u2019.]/g, '').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
const day = (date: string | undefined) => (date ? Date.parse(`${date.slice(0, 10)}T00:00:00Z`) : Number.NaN);

/** The words follow each other in the bank's text, or stand there written as one word. */
export function says(text: string[], words: string[]): boolean {
  if (!words.length) return false;
  const joined = words.join('');
  if (joined.length < 3) return false;
  return text.includes(joined) || text.some((_, at) => words.every((word, i) => text[at + i] === word));
}
/** A company is named by its own words, without "Ltd" and the like. */
export const ownWords = (party: string | undefined) => {
  const all = wordsOf(party);
  const own = all.filter(word => !COMPANY_WORDS.has(word));
  return own.length ? own : all;
};
/** A short number (such as 12) is in too many bank lines to say anything. */
const numbered = (text: string[], number: string | undefined) => {
  const words = wordsOf(number);
  return words.join('').length >= 4 && /\p{N}/u.test(number ?? '') && says(text, words);
};

/** The same amount could also be an even share of one of the party's other documents, or two of them paid together. */
function otherSplit(others: OpenDocument[], cents: number): boolean {
  const dues = new Set<number>();
  for (const { dueCents } of others) {
    if ([2, 3, 4].some(share => Math.abs(dueCents - cents * share) < share) || dues.has(cents - dueCents)) return true;
    dues.add(dueCents);
  }
  return false;
}

export function matchBankLines(input: MatchInput): BankLineMatch[] {
  const { home, documents, movements, parties, incomplete, rateOf } = input;
  const key = (kind: string, currency: string, cents: number) => `${kind}|${currency}|${cents}`;
  const open = new Map<string, OpenDocument[]>();
  for (const doc of documents) {
    const at = key(doc.kind, doc.currency, doc.dueCents);
    open.set(at, [...(open.get(at) ?? []), doc]);
  }
  const ofParty = new Map<string, OpenDocument[]>();
  for (const doc of documents) if (doc.partyId) ofParty.set(`${doc.kind}|${doc.partyId}`, [...(ofParty.get(`${doc.kind}|${doc.partyId}`) ?? []), doc]);
  const recorded = new Map<number, RecordedMovement[]>();
  for (const move of movements) recorded.set(move.amountCents, [...(recorded.get(move.amountCents) ?? []), move]);

  const partyWords = parties.map(party => ({ ...party, words: ownWords(party.name) }));
  const found: BankLineMatch[] = [];
  const wantedBy = new Map<string, number>();
  for (const line of input.lines) {
    if (!line.amountCents || !line.currency) continue;
    const kind = line.amountCents > 0 ? 'invoice' : 'bill';
    const fits = open.get(key(kind, line.currency, Math.abs(line.amountCents))) ?? [];
    if (!fits.length) continue;
    const text = wordsOf(line.description);
    const partyKind = kind === 'invoice' ? 'customer' : 'vendor';
    const doc = fits[0];
    const reasons = new Set<AskReason>();
    if (fits.length > 1) reasons.add('severalDocuments');
    const homeCents = highestInBooks(line.amountCents, line.currency, home, [doc.exchangeRate, rateOf?.(line.currency, line.date)]);
    const doubt = line.currency === home ? null : rateDoubt(doc, line.date, rateOf);
    if (doubt) reasons.add(doubt);
    if (line.bankChange) reasons.add('bankChanged');
    if (line.stillReading) reasons.add('stillReading');
    if (line.undone) reasons.add('undone');
    if (fits.some(fit => fit.waitsForApproval)) reasons.add('notApproved');
    if (incomplete) reasons.add('tooMany');
    const rule = line.suggestion;
    const ruleNames = !!rule?.contactId && fits.some(fit => fit.partyId === rule.contactId) && (!rule.contactKind || rule.contactKind === partyKind);
    if (!fits.some(fit => fit.partyId && (says(text, ownWords(fit.partyName)) || numbered(text, fit.number))) && !ruleNames) reasons.add('notNamed');
    if ((rule?.contactId && !ruleNames) || partyWords.some(party => party.kind === partyKind && !fits.some(fit => fit.partyId === party.id) && says(text, party.words))) reasons.add('namesAnother');
    if (!numbered(text, doc.number) && otherSplit((ofParty.get(`${kind}|${doc.partyId}`) ?? []).filter(other => !fits.includes(other) && other.currency === line.currency), Math.abs(line.amountCents))) reasons.add('otherSplit');
    // a rule that books the line straight to an account and an open document cannot both be right
    if (rule?.accountId) reasons.add('ruleSaysOther');
    const lineDay = day(line.date), docDay = day(doc.date);
    if (!Number.isFinite(lineDay) || (Number.isFinite(docDay) && lineDay < docDay)) reasons.add('beforeDocument');
    const docRateKnown = typeof doc.exchangeRate === 'number' && Number.isFinite(doc.exchangeRate) && doc.exchangeRate > 0;
    const sameMoney = line.currency === home ? recorded.get(line.amountCents) ?? []
      : movements.filter(move => Math.sign(move.amountCents) === Math.sign(line.amountCents)
        && (homeCents !== null ? Math.abs(Math.abs(move.amountCents) / homeCents - 1) <= SAME_MONEY_APART : docRateKnown));
    if (sameMoney.some(move => (!line.accountId || move.accountId === line.accountId)
      && !(Math.abs(day(move.date) - lineDay) > SAME_MONEY_DAYS * 86_400_000))) reasons.add('alreadyRecorded');
    for (const fit of fits) wantedBy.set(`${fit.kind}:${fit.id}`, (wantedBy.get(`${fit.kind}:${fit.id}`) ?? 0) + 1);
    const { id, date, description, amountCents, currency, accountId } = line;
    found.push({ line: { id, date, description, amountCents, currency, accountId }, documents: fits, homeCents, verdict: 'ask', reasons: [...reasons] });
  }
  for (const match of found) {
    if (match.documents.some(doc => (wantedBy.get(`${doc.kind}:${doc.id}`) ?? 0) > 1)) match.reasons.push('severalLines');
    if (!match.reasons.length) match.verdict = 'clear';
  }
  // what can be recorded first, then the oldest
  return found.sort((a, b) => Number(a.verdict === 'ask') - Number(b.verdict === 'ask') || a.line.date.localeCompare(b.line.date) || (a.line.id < b.line.id ? -1 : 1));
}
