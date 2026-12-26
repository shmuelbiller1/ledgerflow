import { useMemo } from 'react';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { labelKey } from '../../../lib/canonicalLineDimensions';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import type { DimensionNode } from '../../../types';
import { labelTitles, valuesWithProjects } from '../domain/labelTitles';

/** Every label's values, with the projects among them when a report reads a project (`wanted`), as the server's reports do. */
export function useValuesWithProjects(wanted: boolean): DimensionNode[] {
  useLedgerCollections(...(wanted ? ['projects'] as const : []));
  const saved = useLedgerStore(s => s.dimensionNodes);
  const projects = useLedgerStore(s => s.projects);
  return useMemo(() => (wanted ? valuesWithProjects(saved || [], projects || []) : saved || []), [wanted, saved, projects]);
}

/** A label's values as the server's reports by label read them, projects included, and what each is called. */
export function useLabelValues(dimensionId: string): { values: DimensionNode[]; name: (code: string) => string } {
  const values = useValuesWithProjects(labelKey(dimensionId) === 'project');
  return useMemo(() => {
    const title = labelTitles(values);
    return { values, name: code => (values.some(node => labelKey(node.dimensionId) === labelKey(dimensionId) && node.id === code) ? title(dimensionId, code) : code) };
  }, [dimensionId, values]);
}
