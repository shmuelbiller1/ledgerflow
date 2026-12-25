/**
 * Sales reps (P-13, src/lib/salesReps.ts): owners and accountants keep the workspace's reps, their
 * commission percentages and customers. Only the server writes them (`salesReps` on the workspace),
 * with new ids for new reps and an audit line. Nothing is posted: commission is a report.
 */
import crypto from 'crypto';
import type { Firestore, Transaction } from '../db/firestore';
import { inTransaction } from '../db/inTransaction';
import { workspaceRole } from '../../lib/periodLock';
import { salesRepsProblem, type SalesRep } from '../../lib/salesReps';
import { mergeSavedList } from './savedListMerge';
import { writeServerAuditLog } from './auditLogService';

export class SalesRepError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'SalesRepError';
  }
}

export async function setSalesReps(db: Firestore, input: { workspaceId: string; uid: string; email?: string; reps: unknown; opened?: unknown }, tx?: Transaction) {
  const invalid = salesRepsProblem(input.reps);
  if (invalid) throw new SalesRepError(400, invalid);
  // FLO-15: inside a command (a drafted step, or its replay at accept) the write joins that transaction
  return inTransaction(db, tx, async t => {
    const ref = db.collection('workspaces').doc(input.workspaceId);
    const workspace = (await t.get(ref)).data();
    if (!workspace) throw new SalesRepError(404, 'Workspace not found');
    const role = workspaceRole(workspace, input.uid);
    if (role !== 'owner' && role !== 'accountant') throw new SalesRepError(403, 'Only owners and accountants keep the sales reps');
    const before = Array.isArray(workspace.salesReps) ? workspace.salesReps as SalesRep[] : [];
    const next = mergeSavedList(input.opened, before, input.reps as SalesRep[]);
    const problem = salesRepsProblem(next);
    if (problem) throw new SalesRepError(400, problem);
    const known = new Set(before.map(r => r.id));
    const reps: SalesRep[] = next.map(r => {
      const groupEntries = r.groupRates ? Object.entries(r.groupRates) : [];
      const groupRates = groupEntries.length > 0
        ? Object.fromEntries(groupEntries.map(([g, rate]) => [g.trim(), rate]))
        : undefined;
      return {
        id: r.id && known.has(r.id) ? r.id : `sr_${crypto.randomBytes(6).toString('hex')}`,
        name: r.name.trim(),
        commissionPercent: r.commissionPercent,
        ...(r.customerIds && r.customerIds.length ? { customerIds: [...new Set(r.customerIds)] } : {}),
        ...(groupRates ? { groupRates } : {}),
      };
    });
    t.update(ref, { salesReps: reps, updatedAt: new Date().toISOString() });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'SALES_REPS_SET', entityType: 'workspaces', entityId: input.workspaceId,
      details: {
        description: `Sales reps: ${reps.map(r => {
          const groups = r.groupRates ? ` [${Object.entries(r.groupRates).map(([g, p]) => `${g}: ${p}%`).join(', ')}]` : '';
          return `${r.name} ${r.commissionPercent}%${groups}`;
        }).join(', ') || 'none'}`,
      },
    }, { db, tx: t });
    return { reps };
  });
}
