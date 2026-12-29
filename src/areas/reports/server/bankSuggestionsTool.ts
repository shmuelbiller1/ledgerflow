/**
 * Tool `bank-line-suggestions`: the waiting bank lines against the open documents of the books,
 * from the same read the bank page runs (`findBankLineMatches`), so a "clear" here means the same
 * thing as on the bank page. Nothing is recorded — this tool only reads.
 */
import { z } from 'zod';
import type { Firestore } from '../../../server/db/firestore';
import { findBankLineMatches } from '../../../server/services/bankLineMatchService';
import type { BankLineMatch, AskReason } from '../../../lib/bankLineMatches';
import type { BooksToolsContext } from './booksTools';
import { toolText } from './booksTools';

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

/** The question of one reason, from the books-tools table, in the language the caller asked for. */
const reasonText = (reason: AskReason, locale: 'en' | 'he' | 'es' = 'en'): string => toolText(`bankSuggestions.${reason}`, locale);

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
    reasons: match.reasons.map(reason => ({ key: reason, note: reasonText(reason, input.locale ?? 'en') })),
    documents: match.documents.map(doc => ({
      kind: doc.kind,
      id: doc.id,
      ...(doc.number ? { number: doc.number } : {}),
      ...(doc.partyName ? { partyName: doc.partyName } : {}),
      amountDueCents: doc.dueCents,
      date: doc.date ?? '',
    })),
  }));
  return { tool: 'bank-line-suggestions', currency: ctx.currency, waiting, incomplete, suggestions, note: toolText('bankSuggestions.note', input.locale ?? 'en') } as BankSuggestionsAnswer;
}
