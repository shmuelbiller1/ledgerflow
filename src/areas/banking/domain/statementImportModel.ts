export function withOccurrenceKeys<T>(items: readonly T[], identity: (item: T) => string) {
  const occurrences = new Map<string, number>();
  return items.map(item => {
    const content = identity(item);
    const occurrence = occurrences.get(content) ?? 0;
    occurrences.set(content, occurrence + 1);
    return { item, key: JSON.stringify([content, occurrence]) };
  });
}

export type StatementResult = Omit<ParsedTx, 'selected'> & { categorySuggestion?: string };

export interface ParsedTx {
  date: string;
  description: string;
  amountCents: number;
  /** Bank reference (bank reference, check number, FITID). */
  reference?: string;
  importIdentity?: string;
  bankAccountId?: string;
  /** Filename supplied by the browser, not a verified server fact. */
  importFile?: string;
  /** Physical start line reported by the browser for mapped CSV records. */
  importRow?: number;
  isDuplicate?: boolean;
  /** A repeated reference inside one imported file: warn only, keep the row selected. */
  referenceWarning?: boolean;
  selected: boolean;
  hasResolvedEntity?: boolean;
  resolutionScore?: number;
  suggestedAccount?: string;
  suggestedProjectId?: string;
  suggestedProject?: string;
  isLearned?: boolean;
  lines?: Array<{
    description: string;
    amountCents: number;
    quantity?: number;
    unitPriceCents?: number;
    category?: string;
    tags?: string[];
  }>;
}
