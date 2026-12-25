import { useMemo, useState } from 'react';
import { useAuthStore } from '../stores/useAuthStore';
import { layoutWithOwn, normalizeColumnLayout, readColumnLayout, storedOrder } from '../lib/columnLayout';
import type { ColumnLayout } from '../lib/columnLayout';
import { readHiddenColumns } from '../lib/transactionColumns';
import { customFieldColumns, type CustomFieldDef } from '../lib/customFields';

const NO_FIELDS: CustomFieldDef[] = [];

export function useTransactionColumnLayout() {
  const uid = useAuthStore(state => state.user?.uid) || 'guest';
  const key = `lf_tx_layout_${uid}`;
  const hiddenKey = `lf_tx_hidden_columns_${uid}`;
  const load = () => ({ key, layout: readColumnLayout(key), hidden: readHiddenColumns(hiddenKey) });
  const [stored, setStored] = useState(load);
  const current = stored.key === key ? stored : load();
  if (stored.key !== key) setStored(current);
  const defs = useAuthStore(state => (state.getCurrentWorkspace()?.customFields as CustomFieldDef[] | undefined) ?? NO_FIELDS);
  const layout = useMemo(() => layoutWithOwn(current.layout, customFieldColumns(defs, 'journal').map(field => ({ id: `own:${field.key}`, label: field.label }))), [current.layout, defs]);
  const persistLayout = (next: ColumnLayout) => {
    setStored({ ...current, layout: next });
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Kept for this visit when storage is blocked. */ }
  };
  const change = (changed: ColumnLayout) => persistLayout(normalizeColumnLayout({ order: storedOrder(current.layout, changed.order), widths: changed.widths }));
  return {
    layout, hiddenColumns: current.hidden,
    setColumnWidth: (id: string, width: number) => change({ ...layout, widths: { ...layout.widths, [id]: width } }),
    moveColumn: (id: string, direction: -1 | 1) => {
      const order = [...layout.order];
      const from = order.indexOf(id), to = from + direction;
      if (from < 1 || from >= order.length - 1 || to < 1 || to >= order.length - 1) return;
      [order[from], order[to]] = [order[to], order[from]];
      change({ ...layout, order });
    },
    resetColumnLayout: () => persistLayout(normalizeColumnLayout(null)),
    toggleColumnVisibility: (id: string) => {
      const next = new Set(current.hidden);
      if (next.has(id)) next.delete(id); else next.add(id);
      setStored({ ...current, hidden: next });
      try { localStorage.setItem(hiddenKey, JSON.stringify([...next])); } catch { /* Kept for this visit. */ }
    },
  };
}
