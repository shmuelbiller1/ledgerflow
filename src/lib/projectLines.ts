import type { DimensionNode, Project, TransactionLine } from '../types';
import { resolveDimensionLabel } from './dimensionUtils';

/**
 * Whether a ledger line belongs to a workspace Project: by its id or name, in the line's map or its old `project`
 * field, or through the project node the line names (ARCH-2: since step 1 the map, and its mirror, hold the node id).
 */
export function isProjectLine(l: TransactionLine | undefined, p: Project | undefined, nodes: readonly DimensionNode[] = []): boolean {
  if (!l || !p) return false;
  if (l.project === p.id || l.project === p.name || l.dimensions?.project === p.id || l.dimensions?.project === p.name) return true;
  if (nodes.length === 0) return false;
  const pName = p.name.trim().toLowerCase();
  for (const candidate of [l.dimensions?.project, l.project]) {
    if (!candidate) continue;
    const resolved = resolveDimensionLabel(nodes as DimensionNode[], 'project', candidate).trim().toLowerCase();
    if (resolved === pName || resolved === p.id.toLowerCase()) return true;
  }
  return false;
}
