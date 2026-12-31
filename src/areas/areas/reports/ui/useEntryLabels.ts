import { useMemo } from 'react';
import { entryLabel, type EntryLabel } from '../domain/entryLabels';
import { useValuesWithProjects } from './useLabelValues';

/** The labels the entries' list has a column for, read with the workspace's values and projects. */
export function useEntryLabels(): Record<'project' | 'class' | 'location', EntryLabel> {
  const nodes = useValuesWithProjects(true);
  return useMemo(() => ({ project: entryLabel('project', nodes), class: entryLabel('class', nodes), location: entryLabel('location', nodes) }), [nodes]);
}
