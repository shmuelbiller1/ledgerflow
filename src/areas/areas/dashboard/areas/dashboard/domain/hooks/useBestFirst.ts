/**
 * KBD-2: accounts in "best first" order for the account lists in typed fields, plus the app's guess for a
 * description (the account past entries with that description were booked to most often).
 */
import { useMemo } from 'react';
import type { ChartAccount } from '../types';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useLedgerCollections } from './useLedgerCollections';
import { suggestCategory } from '../lib/entrySuggestions';
import { accountUses, addUse, pastLines, rankBest, rankItems, rankLineTexts, todayKey, type Uses } from '../lib/suggestionRanking';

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

const LIST_LENGTH = 200;

/** Items for the lines of an invoice or quote: what this customer was invoiced before first. The guess is the first of those not on the document yet. */
export function useItemRanking<I extends { id: string; name: string }>(items: readonly I[], customerId: string | undefined, usedOnDocument: ReadonlyArray<{ itemId?: string; description: string }>): { items: I[]; guessId: string | null } {
  const invoices = useLedgerStore(s => s.invoices);
  useLedgerCollections(...(items.length > 0 ? ['invoices'] as const : []));
  const today = todayKey();
  const ranking = useMemo(() => rankItems(items, items.length === 0 ? [] : pastLines(invoices, d => d.customerId, d => d.items), customerId, today), [items, invoices, customerId, today]);
  const guessId = ranking.ownIds.find(id => !usedOnDocument.some(line => line.itemId === id || line.description === items.find(item => item.id === id)?.name)) ?? null;
  return { items: ranking.items, guessId };
}

/** What was written on this vendor's earlier bills, then on the other bills, for a bill's lines. */
export function useBillLineTexts(vendorId: string | undefined, wanted: boolean): string[] {
  const bills = useLedgerStore(s => s.bills);
  useLedgerCollections(...(wanted ? ['bills'] as const : []));
  const today = todayKey();
  return useMemo(() => (wanted ? rankLineTexts(pastLines(bills, d => d.vendorId, d => d.splits), vendorId, today).slice(0, LIST_LENGTH) : []), [bills, vendorId, wanted, today]);
}

/** Customers or vendors, the ones on the most (and most recent) documents first. */
export function usePartyRanking<P extends { id: string; name?: string }, D extends { status?: string; date?: string }>(parties: readonly P[], documents: readonly D[], partyOf: (document: D) => string | null | undefined): P[] {
  const today = todayKey();
  const uses: Uses = new Map();
  for (const document of documents) if (document.status !== 'void') addUse(uses, partyOf(document), document.date, today);
  return rankBest(parties, { idOf: party => party.id, nameOf: party => party.name || '', uses });
}
