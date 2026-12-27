import { keepLabelNames } from '../../../server/services/lockedCompanyNames';
import { FieldValue } from '../../../server/db/firestore';
import { labelAsDefined, nodeRowId } from '../../../server/commands/dimensions';
import { workspaceIn } from '../../../server/db/oneSaving';
import type { Transaction } from '../../../server/db/firestore';
import type { CommandContext } from '../../../server/commands/types';
import { labelKey } from '../../../lib/canonicalLineDimensions';
import type { DimensionNode, Project } from '../../../types';
import { planJobName } from '../domain/jobNames';

/**
 * Older books keep their label values as a list on the workspace, which every reader uses only while the table has none. One row
 * written to the table would hide all the others, so whoever writes the first one moves the list.
 */
async function valuesStillOnWorkspace(ctx: CommandContext, tx: Transaction): Promise<DimensionNode[]> {
  const workspace = await workspaceIn(ctx.db, tx, ctx.workspaceId);
  const listed = Array.isArray(workspace?.dimensionNodes) ? workspace.dimensionNodes as DimensionNode[] : [];
  if (!listed.length || !(await tx.get(ctx.db.collection('dimensionNodes').where('workspaceId', '==', ctx.workspaceId).limit(1))).empty) return [];
  return listed.filter(node => node?.id && node.dimensionId).map(node => ({ ...node, dimensionId: labelAsDefined(workspace, node.dimensionId) }));
}

/** Settles the name a project is saved with (`planJobName`) and saves its label value when it was renamed. Reads first: call it ahead of the project's own write. */
export async function saveJobName(ctx: CommandContext, tx: Transaction, job: { id: string; name: unknown; before?: unknown; createdAt?: unknown }): Promise<string> {
  if (typeof job.name !== 'string' || !job.name.trim()) return String(job.name ?? '');
  const own = (table: string) => ctx.db.collection(table).where('workspaceId', '==', ctx.workspaceId);
  // older books may spell the label "Project", and their values with it
  const label = labelAsDefined(ctx.workspace, 'project');
  const [projects, rows] = await Promise.all([tx.get(own('projects')), tx.get(own('dimensionNodes').where('dimensionId', 'in', [...new Set(['project', label])]))]);
  const others = projects.docs.filter(row => row.id !== job.id).map(row => ({ ...(row.data() as Project), id: row.id }));
  const listed = rows.empty ? await valuesStillOnWorkspace(ctx, tx) : [];
  const values = listed.length ? listed.filter(node => labelKey(node.dimensionId) === 'project') : rows.docs.map(row => row.data() as unknown as DimensionNode);
  const { name, value: planned } = planJobName({ id: job.id, name: job.name, createdAt: typeof job.createdAt === 'string' ? job.createdAt : new Date().toISOString(), ...(typeof job.before === 'string' ? { before: job.before } : {}) }, others, values);
  if (!planned) return name;
  const value = values.some(node => node.id === planned.id) ? planned : { ...planned, dimensionId: label };
  const saved = [...listed.filter(node => labelKey(node.dimensionId) !== 'project' || node.id !== value.id), value];
  await keepLabelNames(ctx.db, tx, ctx.workspaceId, saved);
  const updatedAt = new Date().toISOString();
  for (const node of saved) {
    const row = rows.docs.find(r => (r.data() as { id?: string }).id === node.id);
    tx.set(row?.ref ?? ctx.db.collection('dimensionNodes').doc(nodeRowId(ctx.workspaceId, node.dimensionId, node.id)), { ...node, workspaceId: ctx.workspaceId, updatedAt });
  }
  if (listed.length) tx.update(ctx.db.collection('workspaces').doc(ctx.workspaceId), { dimensionNodes: FieldValue.delete() });
  return name;
}
