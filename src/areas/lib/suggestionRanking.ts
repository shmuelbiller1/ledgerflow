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
  /** Uses with this customer or vendor only: everything in here goes before the rest. */
  own?: Uses;
  /** The app's guess: put first. */
  firstId?: string | null;
}

/** Items in "best first" order (a new array; the input is not changed). */
export function rankBest<T>(items: readonly T[], { idOf, nameOf, uses, own, firstId }: RankOptions<T>): T[] {
  const score = (t: T) => uses?.get(idOf(t))?.score ?? 0;
  const ownScore = (t: T) => own?.get(idOf(t))?.score ?? 0;
  const last = (t: T) => uses?.get(idOf(t))?.last ?? '';
  return [...items].sort((a, b) => {
    if (firstId) {
      const fa = idOf(a) === firstId;
      const fb = idOf(b) === firstId;
      if (fa !== fb) return fa ? -1 : 1;
    }
    return ownScore(b) - ownScore(a) || score(b) - score(a) || last(b).localeCompare(last(a)) || nameOf(a).localeCompare(nameOf(b));
  });
}

/** Distinct strings, best first: the given guess, then most (and most recently) used, then by name. */
export function rankStrings(values: Iterable<string | null | undefined>, uses: Uses, firstValue?: string | null, own?: Uses): string[] {
  const seen = new Map<string, string>();
  for (const v of values) {
    const t = (v ?? '').trim();
    if (t && !seen.has(t.toLocaleLowerCase())) seen.set(t.toLocaleLowerCase(), t);
  }
  // "Amazon" and "amazon" are one choice: their uses add up
  const fold = (from: Uses): Uses => {
    const folded: Uses = new Map();
    for (const [k, u] of from) {
      const key = k.trim().toLocaleLowerCase();
      if (!key) continue;
      if (!seen.has(key)) seen.set(key, k.trim());
      const prev = folded.get(key) ?? { score: 0, last: '' };
      folded.set(key, { score: prev.score + u.score, last: u.last > prev.last ? u.last : prev.last });
    }
    return folded;
  };
  const folded = fold(uses);
  const foldedOwn = own && fold(own);
  const firstKey = firstValue?.trim().toLocaleLowerCase() || null;
  return rankBest([...seen.values()], { idOf: v => v.toLocaleLowerCase(), nameOf: v => v, uses: folded, own: foldedOwn, firstId: firstKey && seen.has(firstKey) ? firstKey : null });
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

/** A line of an earlier invoice, quote, bill or order: what it was, for whom, and when. */
export interface PastLine { itemId?: string | null; text?: string | null; partyId?: string | null; date?: string | null }

interface PastDocument { status?: string; date?: string; issueDate?: string; deletedAt?: unknown }

const NOT_MADE = new Set(['draft', 'void', 'cancelled', 'rejected', 'declined']);

/** The lines of earlier documents; drafts, voided, refused and deleted documents don't count as use. */
export function pastLines<D extends PastDocument>(
  documents: readonly D[] | null | undefined,
  partyOf: (document: D) => string | null | undefined,
  linesOf: (document: D) => ReadonlyArray<{ itemId?: string; description?: string }> | null | undefined,
): PastLine[] {
  return (documents ?? []).flatMap(document => (document.deletedAt || NOT_MADE.has(String(document.status))
    ? []
    : (linesOf(document) ?? []).map(line => ({ itemId: line.itemId, text: line.description, partyId: partyOf(document), date: document.date || document.issueDate }))));
}

/** How often each key was used: overall, and with this customer or vendor. */
function lineUses(lines: readonly PastLine[], partyId: string | null | undefined, today: string, keyOf: (line: PastLine) => string | null | undefined): { uses: Uses; own: Uses } {
  const uses: Uses = new Map();
  const own: Uses = new Map();
  for (const line of lines) {
    const key = keyOf(line);
    addUse(uses, key, line.date, today);
    if (partyId && line.partyId === partyId) addUse(own, key, line.date, today);
  }
  return { uses, own };
}

/** Items in "best first" order: what this customer or vendor had, then what is used most, then by name. */
export function rankItems<I extends { id: string; name: string }>(items: readonly I[], lines: readonly PastLine[], partyId: string | null | undefined, today: string): { items: I[]; ownIds: string[] } {
  const byName = new Map(items.map(item => [item.name.trim().toLocaleLowerCase(), item.id]));
  // a service fills in its name and price without linking the line to the item
  const { uses, own } = lineUses(lines, partyId, today, line => line.itemId || byName.get((line.text ?? '').trim().toLocaleLowerCase()));
  const ranked = rankBest(items, { idOf: item => item.id, nameOf: item => item.name, uses, own });
  return { items: ranked, ownIds: ranked.filter(item => own.has(item.id)).map(item => item.id) };
}

/** Line texts in "best first" order: what was written for this customer or vendor, then the rest. */
export function rankLineTexts(lines: readonly PastLine[], partyId: string | null | undefined, today: string, others: Iterable<string | null | undefined> = []): string[] {
  const { uses, own } = lineUses(lines, partyId, today, line => line.text);
  return rankStrings(others, uses, null, own);
}
