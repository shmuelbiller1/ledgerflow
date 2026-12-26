import { useMemo } from 'react';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { labelKey } from '../../../lib/canonicalLineDimensions';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import type { DimensionNode } from '../../../types';
import { labelTitles, valuesWithProjects } from '../domain/labelTitles';

/** A label's values as the server's reports by label read them, projects included, and what each is called. */
export function useLabelValues(dimensionId: string): { values: DimensionNode[]; name: (code: string) => string } {
  const isProject = labelKey(dimensionId) === 'project';
  useLedgerCollections(...(isProject ? ['projects'] as const : []));
  const saved = useLedgerStore(s => s.dimensionNodes);
  const projects = useLedgerStore(s => s.projects);
  return useMemo(() => {
    const values = isProject ? valuesWithProjects(saved || [], projects || []) : saved || [], title = labelTitles(values);
    return { values, name: code => (values.some(node => labelKey(node.dimensionId) === labelKey(dimensionId) && node.id === code) ? title(dimensionId, code) : code) };
  }, [dimensionId, isProject, saved, projects]);
}
