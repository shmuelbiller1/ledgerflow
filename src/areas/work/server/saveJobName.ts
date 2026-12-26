import { keepLabelNames } from '../../../server/services/lockedCompanyNames';
import type { Transaction } from '../../../server/db/firestore';
import type { CommandContext } from '../../../server/commands/types';
import type { DimensionNode, Project } from '../../../types';
import { planJobName } from '../domain/jobNames';

/** Settles the name a project is saved with (`planJobName`) and saves its label value when it was renamed. Reads first: call it ahead of the project's own write. */
export async function saveJobName(ctx: CommandContext, tx: Transaction, job: { id: string; name: unknown; before?: unknown; createdAt?: unknown }): Promise<string> {
  if (typeof job.name !== 'string' || !job.name.trim()) return String(job.name ?? '');
  const own = (table: string) => ctx.db.collection(table).where('workspaceId', '==', ctx.workspaceId);
  const [projects, rows] = await Promise.all([tx.get(own('projects')), tx.get(own('dimensionNodes').where('dimensionId', '==', 'project'))]);
  const others = projects.docs.filter(row => row.id !== job.id).map(row => ({ ...(row.data() as Project), id: row.id }));
  const values = rows.docs.map(row => row.data() as unknown as DimensionNode);
  const { name, value } = planJobName({ id: job.id, name: job.name, createdAt: typeof job.createdAt === 'string' ? job.createdAt : new Date().toISOString(), ...(typeof job.before === 'string' ? { before: job.before } : {}) }, others, values);
  if (!value) return name;
  await keepLabelNames(ctx.db, tx, ctx.workspaceId, [value]);
  const row = rows.docs.find(r => (r.data() as { id?: string }).id === value.id);
  tx.set(row?.ref ?? ctx.db.collection('dimensionNodes').doc(`${ctx.workspaceId}_project_${value.id}`), { ...value, workspaceId: ctx.workspaceId, updatedAt: new Date().toISOString() });
  return name;
}
