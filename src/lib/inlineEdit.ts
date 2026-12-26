/**
 * Edit in place (I-22) and help while typing (I-23): pure helpers for InlineEdit.
 */
import { TruthEngine } from '../modules/integrity/TruthEngine';
import { isEmailShape } from './textShape';
import { formatDecimal } from './moneyFormat';
import { isSum } from './amountExpression';
import { sumCents } from './numberFields';

export type InlineKind = 'text' | 'email' | 'tel' | 'number' | 'money' | 'date' | 'textarea' | 'select';

/** What a typed value becomes: money → integer cents, number → number, else trimmed text. Null when invalid. */
export function parseInlineValue(kind: InlineKind, raw: string, currency?: string | null): string | number | null {
  const text = raw.trim();
  if (kind === 'money') {
    if (!text) return 0;
    if (isSum(text)) return sumCents(text, currency);
    if (!/^-?[\d.,\s]+$/.test(text.replace(/[^\d.,\s-]/g, '')) || !/\d/.test(text)) return null;
    // MU-01: in the currency's own minor units (whole yen, three-decimal dinars); cents when none is given
    return TruthEngine.parseAmountToCents(text, currency);
  }
  if (kind === 'number') {
    if (!text) return 0;
    const n = Number(text.replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  if (kind === 'email' && text && !isEmailShape(text)) return null;
  if (kind === 'date' && text && !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  return text;
}

/** The text put in the box when editing starts (money in minor units → "12.50"; ¥1,250 → "1250"). */
export function inlineEditText(kind: InlineKind, value: unknown, currency?: string | null): string {
  if (value === null || value === undefined) return '';
  if (kind === 'money' && typeof value === 'number') return formatDecimal(value, currency);
  return String(value);
}

/** True when saving would change nothing. */
export function sameInlineValue(kind: InlineKind, before: unknown, after: string | number, raw?: string): boolean {
  if (kind === 'money' || kind === 'number') {
    const unset = before === undefined || before === null || before === '';
    // an empty field left blank stays empty (a missing credit limit is not saved as 0) ...
    if (unset) return raw !== undefined && raw.trim() === '';
    // ... while a typed 0 on an empty field is a real value (a standard cost of 0)
    return Number(before) === after;
  }
  return String(before ?? '').trim() === after;
}

/**
 * Suggestions learned from the workspace's own records: the distinct values of a field, the most
 * used first (then A–Z), blanks left out, at most `limit`.
 */
export function suggestionsFrom<T>(records: T[], pick: (r: T) => unknown, limit = 50): string[] {
  const counts = new Map<string, { value: string; n: number }>();
  for (const r of records) {
    const raw = pick(r);
    for (const v of Array.isArray(raw) ? raw : [raw]) {
      if (typeof v !== 'string' || !v.trim()) continue;
      const value = v.trim();
      const key = value.toLocaleLowerCase();
      const hit = counts.get(key);
      if (hit) hit.n++; else counts.set(key, { value, n: 1 });
    }
  }
  return [...counts.values()].sort((a, b) => b.n - a.n || a.value.localeCompare(b.value)).slice(0, limit).map(c => c.value);
}

/**
 * I-23: completions for a comma-separated list typed in one box (tags, email recipients). A datalist option
 * replaces the whole box, so each option is the items typed so far plus one more from `pool`: the last item
 * is the one being typed unless it is already a whole value (the box opens with the saved list), items already
 * there are not offered again, and what is typed now is kept — not the saved list. Any case is one value.
 */
export function listCompletions(draft: string, pool: readonly string[], limit = 30): string[] {
  const typed = draft.split(',').map(t => t.trim());
  const last = typed[typed.length - 1] || '';
  const known = new Set(pool.map(t => t.toLocaleLowerCase()));
  // the part being typed narrows the pool before the limit, so a value past the first `limit` is still offered
  // once its start is typed (Codex P2 on #1176); a browser matches anywhere in the value, so this does too
  const partial = known.has(last.toLocaleLowerCase()) ? '' : last.toLocaleLowerCase();
  if (!known.has(last.toLocaleLowerCase())) typed.pop();
  const kept = typed.filter(Boolean);
  const taken = new Set(kept.map(t => t.toLocaleLowerCase()));
  const before = kept.join(', ');
  return pool
    .filter(t => !taken.has(t.toLocaleLowerCase()) && (!partial || t.toLocaleLowerCase().includes(partial)))
    .slice(0, limit)
    .map(t => (before ? `${before}, ${t}` : t));
}
