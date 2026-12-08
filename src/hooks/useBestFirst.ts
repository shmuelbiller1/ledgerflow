/**
 * KBD-2: accounts in "best first" order for the account lists in typed fields, plus the app's guess for a
 * description (the account past entries with that description were booked to most often).
 */
import { useMemo } from 'react';
import type { ChartAccount } from '../types';
import { useLedgerStore } from '../stores/useLedgerStore';
import { suggestCategory } from '../lib/entrySuggestions';
import { accountUses, rankBest, todayKey } from '../lib/suggestionRanking';

export interface AccountRanking {
  /** Every account, most (and most recently) used first. */
  ranked: ChartAccount[];
  /** The guessed account id for a description, or null. */
  guessFor: (description: string | null | undefined) => string | null;
  /** `ranked` with the guess for this description moved to the front. */
  rankedFor: (description: string | null | undefined) => { accounts: ChartAccount[]; guessId: string | null };
}

export function useAccountRanking(accounts: readonly ChartAccount[]): AccountRanking {
  const transactions = useLedgerStore(s => s.transactions);
  const today = todayKey();
  return useMemo(() => {
    const live = accounts.filter(a => !a.isArchived);
    const ranked = rankBest(live, { idOf: a => a.id, nameOf: a => a.name, uses: accountUses(transactions, today) });
    const cache = new Map<string, string | null>();
    const guessFor = (description: string | null | undefined) => {
      const text = (description ?? '').trim();
      if (!text) return null;
      if (!cache.has(text)) cache.set(text, suggestCategory(text, transactions || [], live)?.id ?? null);
      return cache.get(text) ?? null;
    };
    const rankedFor = (description: string | null | undefined) => {
      const guessId = guessFor(description);
      if (!guessId) return { accounts: ranked, guessId };
      const guess = ranked.find(a => a.id === guessId);
      return { accounts: guess ? [guess, ...ranked.filter(a => a.id !== guessId)] : ranked, guessId };
    };
    return { ranked, guessFor, rankedFor };
  }, [accounts, transactions, today]);
}
