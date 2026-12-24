import { useMemo } from 'react';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { searchLabelsOf } from '../lib/labelSearch';
import type { LabelCatalog } from '../lib/labelExpression';

/** The workspace's labels and their values, for finding entries by label (labelSearch.ts). */
export function useLabelCatalog(): LabelCatalog {
  const own = useAuthStore(s => s.getCurrentWorkspace()?.dimensions);
  const nodes = useLedgerStore(s => s.dimensionNodes);
  return useMemo(() => ({ dimensions: searchLabelsOf(own), nodes: nodes || [] }), [own, nodes]);
}
