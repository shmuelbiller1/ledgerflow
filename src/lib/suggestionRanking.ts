/**
 * "Best first" order for the choice lists in typed fields (KBD-2).
 *
 * Every list puts, in this order:
 *   1. the app's guess for this field, when it has one (for example the account past entries with the same
 *      description were booked to);
 *   2. the choices used most, recent use counting more than old use (each use counts half as much after
 *      `halfLifeDays`, 90 days by default);
 *   3. the rest by name.
 *
 * The keyboard picker (keyboardSuggest.ts) keeps this order: Tab takes the first choice that starts with what
 * was typed, so the best one is the one Tab takes.
 */
import type { Transaction } from '../model/ledger';
import { isPostable } from './txFilters';

export interface Use { score: number; last: string }
export type Uses = Map<string, Use>;

const DAY_MS = 86_400_000;

/** Adds one use of `key` on `date` (YYYY-MM-DD or ISO); undated uses count as old. */
export function addUse(uses: Uses, key: string | null | undefined, date: string | null | undefined, today: string, halfLifeDays = 90): void {
  const k = (key ?? '').trim();
  if (!k) return;
  const d = String(date ?? '').slice(0, 10);
  const ageDays = d ? Math.max(0, (Date.parse(today) - Date.parse(d)) / DAY_MS) : halfLifeDays * 4;
  const weight = Number.isFinite(ageDays) ? Math.pow(0.5, ageDays / halfLifeDays) : 0.0625;
  const seen = uses.get(k) ?? { score: 0, last: '' };
  uses.set(k, { score: seen.score + weight, last: d > seen.last ? d : seen.last });
}

export interface RankOptions<T> {
  idOf: (item: T) => string;
  nameOf: (item: T) => string;
  uses?: Uses;
  /** The app's guess: put first. */
  firstId?: string | null;
}

/** Items in "best first" order (a new array; the input is not changed). */
export function rankBest<T>(items: readonly T[], { idOf, nameOf, uses, firstId }: RankOptions<T>): T[] {
  const score = (t: T) => uses?.get(idOf(t))?.score ?? 0;
  const last = (t: T) => uses?.get(idOf(t))?.last ?? '';
  return [...items].sort((a, b) => {
    if (firstId) {
      const fa = idOf(a) === firstId;
      const fb = idOf(b) === firstId;
      if (fa !== fb) return fa ? -1 : 1;
    }
    return score(b) - score(a) || last(b).localeCompare(last(a)) || nameOf(a).localeCompare(nameOf(b));
  });
}

/** Distinct strings, best first: the given guess, then most (and most recently) used, then by name. */
export function rankStrings(values: Iterable<string | null | undefined>, uses: Uses, firstValue?: string | null): string[] {
  const seen = new Map<string, string>();
  for (const v of values) {
    const t = (v ?? '').trim();
    if (t && !seen.has(t.toLocaleLowerCase())) seen.set(t.toLocaleLowerCase(), t);
  }
  // "Amazon" and "amazon" are one choice: their uses add up
  const folded: Uses = new Map();
  for (const [k, u] of uses) {
    const key = k.trim().toLocaleLowerCase();
    if (!key) continue;
    if (!seen.has(key)) seen.set(key, k.trim());
    const prev = folded.get(key) ?? { score: 0, last: '' };
    folded.set(key, { score: prev.score + u.score, last: u.last > prev.last ? u.last : prev.last });
  }
  const firstKey = firstValue?.trim().toLocaleLowerCase() || null;
  return rankBest([...seen.values()], { idOf: v => v.toLocaleLowerCase(), nameOf: v => v, uses: folded, firstId: firstKey && seen.has(firstKey) ? firstKey : null });
}

// Voided, draft, failed and deleted entries are not suggestions (the same rule the ledger's totals use).
const counted = (tx: Transaction) => isPostable(tx);

/** How often (and how recently) each account was booked to. */
export function accountUses(transactions: readonly Transaction[] | null | undefined, today: string): Uses {
  const uses: Uses = new Map();
  for (const tx of transactions ?? []) {
    if (!counted(tx)) continue;
    for (const l of tx.lines ?? []) addUse(uses, l.accountId, tx.date, today);
  }
  return uses;
}

/** The values a transaction field (payee, project, …) holds on entries that count. */
export function fieldValues(transactions: readonly Transaction[] | null | undefined, pick: (tx: Transaction) => string | null | undefined): string[] {
  const values: string[] = [];
  for (const tx of transactions ?? []) {
    const value = counted(tx) ? pick(tx) : null;
    if (value) values.push(value);
  }
  return values;
}

/** How often each value of a transaction field (payee, project, …) was used. */
export function fieldUses(transactions: readonly Transaction[] | null | undefined, pick: (tx: Transaction) => string | null | undefined, today: string): Uses {
  const uses: Uses = new Map();
  for (const tx of transactions ?? []) if (counted(tx)) addUse(uses, pick(tx), tx.date, today);
  return uses;
}

/** Today as YYYY-MM-DD (local time), for the recency weights. */
export function todayKey(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}
