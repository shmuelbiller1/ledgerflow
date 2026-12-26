/**
 * What a label's value is called in a report's rows. Rows are kept by the value's code, because two values may have one name
 * ("Flat 1" in two houses); such a name says which one it is, by the value above it or else by the code.
 */
import { labelKey } from '../../../lib/canonicalLineDimensions';
import { resolveDimensionLabel } from '../../../lib/dimensionUtils';
import type { DimensionNode, Project } from '../../../types';
import { jobReader } from '../../work/domain/jobNames';

/** The labels' values, with each project that has no value of its own under the Project label: it is one by its name, and its id means it too. */
export function valuesWithProjects(nodes: readonly DimensionNode[], projects: ReadonlyArray<Pick<Project, 'id' | 'name'> & { createdAt?: string }>): DimensionNode[] {
  if (!projects.length) return [...nodes];
  const jobs = jobReader(projects, nodes);
  const own = new Set(nodes.filter(node => labelKey(node.dimensionId) === 'project').map(node => jobs.of(node.id)?.id));
  return [...nodes, ...projects.filter(p => !own.has(p.id)).map(p => ({ id: jobs.title(p), dimensionId: 'project', description: jobs.title(p), aliases: [p.id] }) as DimensionNode)];
}

export function labelTitles(nodes: readonly DimensionNode[]): (dimensionId: string, code: string) => string {
  const byCode = new Map<string, DimensionNode>(), sharing = new Map<string, DimensionNode[]>();
  const at = (dimensionId: string, text: string) => JSON.stringify([labelKey(dimensionId), labelKey(text)]);
  const nameOf = (node: DimensionNode) => node.description || node.id;
  for (const node of nodes) {
    byCode.set(at(node.dimensionId, node.id), node);
    const name = at(node.dimensionId, nameOf(node));
    sharing.set(name, [...(sharing.get(name) ?? []), node]);
  }
  const above = (node: DimensionNode) => { const parent = node.parentId && byCode.get(at(node.dimensionId, node.parentId)); return parent ? nameOf(parent) : ''; };
  const known = new Map<string, string>();
  const title = (dimensionId: string, code: string) => {
    const node = byCode.get(at(dimensionId, code));
    if (!node) return resolveDimensionLabel(nodes as DimensionNode[], dimensionId, code);
    const others = sharing.get(at(dimensionId, nameOf(node)))!.filter(other => other !== node);
    if (!others.length) return nameOf(node);
    const parent = above(node);
    return `${nameOf(node)} (${parent && others.every(other => labelKey(above(other)) !== labelKey(parent)) ? parent : node.id})`;
  };
  return (dimensionId, code) => {
    const key = at(dimensionId, code), text = known.get(key) ?? title(dimensionId, code);
    known.set(key, text);
    return text;
  };
}
