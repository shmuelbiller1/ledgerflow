import { ledgerWords } from '../locales/areas/ledger';

/** Stable presentation IDs; no ledger values or record data are stored here. */
export const COLUMN_IDS = ['select', 'date', 'description', 'category', 'project', 'class', 'location', 'amount', 'balance', 'status', 'actions'] as const;
export type ColumnId = (typeof COLUMN_IDS)[number];
/** What a column is called, in the reader's language. */
export const columnLabel = (id: ColumnId): string => ledgerWords.t(`transactionColumn.${id}`);

/** An own field of journal entries as a column of the list (OR-3). `id` is `own:<the field's key>`. */
export interface OwnColumn { id: string; label: string }
/** Kept on this device for every set of books the person opens, so an own field of other books keeps its place too. */
export const isOwnColumn = (id: string): boolean => /^own:[A-Za-z][\w-]{0,39}$/.test(id);

export interface ColumnLayout { order: string[]; widths: Record<string, number>; own?: readonly OwnColumn[] }
const builtIn: ReadonlySet<string> = new Set(COLUMN_IDS);
const known = { has: (id: string) => builtIn.has(id) || isOwnColumn(id) };
export function normalizeColumnLayout(raw: unknown): ColumnLayout {
  const input = raw && typeof raw === 'object' ? raw as { order?: unknown; widths?: unknown } : {};
  const middle = Array.isArray(input.order) ? input.order.filter((id): id is string => typeof id === 'string' && known.has(id) && id !== 'select' && id !== 'actions') : [];
  const order = ['select', ...new Set([...middle, ...COLUMN_IDS.filter(id => id !== 'select' && id !== 'actions')]), 'actions'];
  const widths: Record<string, number> = {};
  if (input.widths && typeof input.widths === 'object') for (const [id, width] of Object.entries(input.widths)) {
    if (known.has(id) && id !== 'select' && typeof width === 'number' && Number.isFinite(width)) widths[id] = Math.min(600, Math.max(64, Math.round(width)));
  }
  return { order, widths };
}
/** The stored layout for the books that are open: their own fields are in, those of other books are not. */
export function layoutWithOwn(stored: ColumnLayout, own: readonly OwnColumn[]): ColumnLayout {
  if (!own.length && !stored.order.some(isOwnColumn)) return stored;
  const here = new Set(own.map(field => field.id));
  const kept = stored.order.filter(id => !isOwnColumn(id) || here.has(id));
  const added = own.map(field => field.id).filter(id => !kept.includes(id));
  // a field that has no place yet stands before the amount
  const at = kept.indexOf('amount');
  return { order: [...kept.slice(0, at), ...added, ...kept.slice(at)], widths: stored.widths, own };
}

/** Writes an order made with one set of books back over the stored one; the own fields of other books stay where they are. */
export function storedOrder(stored: ColumnLayout, order: readonly string[]): string[] {
  const here = new Set(order);
  const next = order.filter(id => !stored.order.includes(id));
  const base = [...stored.order.slice(0, -1), ...next, 'actions'];
  let at = 0;
  return base.map(id => (here.has(id) ? order[at++] : id));
}
export function readColumnLayout(key: string): ColumnLayout {
  try { return normalizeColumnLayout(JSON.parse(localStorage.getItem(key) || '{}')); }
  catch { return normalizeColumnLayout(null); }
}
