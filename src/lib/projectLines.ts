import type { DimensionNode, Project, Transaction, TransactionLine } from '../types';
import { jobReader, type JobReader } from '../areas/work/domain/jobNames';

/**
 * Whether a ledger line belongs to a workspace Project: by its id or name, in the line's map or its old `project`
 * field, or through the project node the line names (ARCH-2: since step 1 the map, and its mirror, hold the node id).
 * Pass a reader made from all projects (`jobReader`) where there is more than one, so a shared name counts once.
 */
export function isProjectLine(l: TransactionLine | undefined, p: Project | undefined, nodes: readonly DimensionNode[] = [], jobs: JobReader<Project> = jobReader(p ? [p] : [], nodes)): boolean {
  if (!l || !p) return false;
  return [l.dimensions?.project, l.project].some(value => Boolean(value) && jobs.of(value!)?.id === p.id);
}

/** Whether an entry belongs to a project: by its own project, or by one of its lines or their parts. */
export function isProjectEntry(t: Transaction | undefined, p: Project | undefined, nodes: readonly DimensionNode[] = [], jobs: JobReader<Project> = jobReader(p ? [p] : [], nodes)): boolean {
  if (!t || !p) return false;
  return t.projectId === p.id || Boolean(t.project && jobs.of(t.project)?.id === p.id) || Boolean(t.lines?.some(l => isProjectLine(l, p, nodes, jobs)));
}
