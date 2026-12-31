import { useMemo } from 'react';
import { LedgerEngine } from '../../../kernel/ledger/LedgerEngine';
import { searchThresholds, TransactionQueryEngine } from '../../../lib/TransactionQueryEngine';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import type { Transaction } from '../../../types';
import { useEntryParties } from './useEntryParties';
import { useValuesWithProjects } from './useLabelValues';

const NOTHING: Transaction[] = [];

/** The entries a typed search finds, by id, read exactly as the entries' own list reads it: who, accounts, labels, amounts and dates. Null when nothing is typed. */
export function useEntrySearch(typed: string): ReadonlySet<string> | null {
  const asked = Boolean(typed.trim());
  const entries = useLedgerStore(s => (asked ? s.transactions : NOTHING));
  const accounts = useLedgerStore(s => s.accounts);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const userUid = useAuthStore(s => s.user?.uid);
  const dimensionNodes = useValuesWithProjects(asked);
  const parties = useEntryParties(entries, asked);
  const normalized = useMemo(() => LedgerEngine.normalize(entries), [entries]);
  const thresholds = useMemo(() => searchThresholds(normalized), [normalized]);
  const dimensions = workspace?.dimensions, currency = workspace?.currency;
  return useMemo(() => (asked
    ? new Set(TransactionQueryEngine.query({ normalized, filterCriteria: null, searchTerm: typed, accounts, activeView: null, dimensionNodes, dimensions, thresholds, userUid, currency, parties }).map(t => t.id))
    : null), [asked, typed, normalized, accounts, dimensionNodes, dimensions, thresholds, userUid, currency, parties]);
}
