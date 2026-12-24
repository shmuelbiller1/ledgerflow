import { ledgerWords } from '../locales/areas/ledger';

/** Stable presentation IDs; no ledger values or record data are stored here. */
export const COLUMN_IDS = ['select', 'date', 'description', 'category', 'project', 'class', 'location', 'amount', 'balance', 'status', 'actions'] as const;
export type ColumnId = (typeof COLUMN_IDS)[number];
/** What a column is called, in the reader's language. */
export const columnLabel = (id: ColumnId): string => ledgerWords.t(`transactionColumn.${id}`);

export interface ColumnLayout { order: string[]; widths: Record<string, number> }
const known: ReadonlySet<string> = new Set(COLUMN_IDS);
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
export function readColumnLayout(key: string): ColumnLayout {
  try { return normalizeColumnLayout(JSON.parse(localStorage.getItem(key) || '{}')); }
  catch { return normalizeColumnLayout(null); }
}
