/**
 * Tool `bank-line-suggestions`: the waiting bank lines against the open documents of the books,
 * from the same read the bank page runs (`findBankLineMatches`), so a "clear" here means the same
 * thing as on the bank page. Nothing is recorded — this tool only reads.
 */
import { z } from 'zod';
import type { Firestore } from '../../../server/db/firestore';
import { findBankLineMatches } from '../../banking/server';
import type { BankLineMatch, AskReason } from '../../banking/server';
import type { BooksToolsContext } from './booksTools';
import { textFor } from './booksTools';

export const bankLineSuggestionsInput = z.object({
  locale: z.enum(['en', 'he', 'es']).optional()
    .describe('The language for the free-text in the answer; omit for English'),
}).strict();

export type BankLineSuggestionsInput = z.infer<typeof bankLineSuggestionsInput>;

export interface BankSuggestion {
  lineId: string;
  date: string;
  description: string;
  amountCents: number;
  currency: string;
  homeCents: number | null;
  verdict: 'clear' | 'ask';
  reasons: Array<{ key: AskReason; note: string }>;
  documents: Array<{
    kind: 'invoice' | 'bill';
    id: string;
    number?: string;
    partyName?: string;
    amountDueCents: number;
    date: string;
  }>;
}

export interface BankSuggestionsAnswer {
  tool: 'bank-line-suggestions';
  currency: string;
  /** the waiting lines the books already know about (the same count the bank page shows) */
  waiting: number;
  incomplete: boolean;
  suggestions: BankSuggestion[];
  note: string;
}

/** What each reason means in English; the key is the machine answer and the sentence has a row in server-answers. */
const REASON_WORDS: Record<AskReason, string> = {
  severalDocuments: 'More than one open document has the same amount and currency.',
  severalLines: 'More than one waiting line fits the same open document.',
  notNamed: 'The bank line does not name the document, its party or its number.',
  namesAnother: 'The line names another party that the document is not with.',
  alreadyRecorded: 'The same amount is already recorded near the same date.',
  beforeDocument: 'The line is dated before the document it would pay.',
  noRate: 'No day rate for this currency on the day the line moved.',
  rateApart: 'The document’s rate is far apart from the day rate.',
  ruleSaysOther: 'An approved bank rule records this line somewhere else.',
  bankChanged: 'The bank line was changed since it was recorded.',
  stillReading: 'The bank is still sending this history; the line may yet change.',
  otherSplit: 'The same amount could also be a share of another document of the same party.',
  undone: 'The line was recorded alone before and taken back.',
  notApproved: 'The bill waits for approval that nobody has given.',
  tooMany: 'Some rows were not read; "nothing else fits" cannot be said.',
  unmatched: 'The line does not fit an open invoice or bill and no approved rule covers it.',
};

export async function runBankLineSuggestions(db: Firestore, ctx: BooksToolsContext, input: BankLineSuggestionsInput = {}): Promise<BankSuggestionsAnswer> {
  const { workspaceId } = ctx;
  const { matches, waiting, incomplete } = await findBankLineMatches(db, workspaceId, ctx.workspace);
  const suggestions = matches.map((match: BankLineMatch) => ({
    lineId: match.line.id,
    date: match.line.date,
    description: match.line.description,
    amountCents: match.line.amountCents,
    currency: match.line.currency,
    homeCents: match.homeCents,
    verdict: match.verdict,
    reasons: match.reasons.map(reason => ({ key: reason, note: textFor(REASON_WORDS[reason], input.locale ?? 'en') })),
    documents: match.documents.map(doc => ({
      kind: doc.kind,
      id: doc.id,
      ...(doc.number ? { number: doc.number } : {}),
      ...(doc.partyName ? { partyName: doc.partyName } : {}),
      amountDueCents: doc.dueCents,
      date: doc.date ?? '',
    })),
  }));
  return {
    tool: 'bank-line-suggestions',
    currency: ctx.currency,
    waiting,
    incomplete,
    suggestions,
    note: textFor('A “clear” suggestion is the same answer the bank page gives; nothing is recorded.', input.locale ?? 'en'),
  } as BankSuggestionsAnswer;
}
