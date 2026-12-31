/**
 * C-56: the facts of the books and of label values (`workspaces.factSources`), replaced whole by owners and
 * accountants through `savedlist.facts`. The check and the stamping are src/lib/rules/factSourcesSave.ts: who
 * verified a fact and when come from the server (the caller, the workspace's day), never from the request.
 */
import { inTransaction } from '../db/inTransaction';
import type { Firestore, Transaction } from '../db/firestore';
import { workspaceRole } from '../../lib/periodLock';
import { workspaceToday } from '../../lib/approvalDelegation';
import type { FactSources } from '../../lib/rules/facts';
import { factSourcesProblem, stampFactSources } from '../../lib/rules/factSourcesSave';
import { writeServerAuditLog } from './auditLogService';
import { withLabelFamily } from '../../areas/accounting/server/labelFamilies';

export class FactSourceError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'FactSourceError';
  }
}

export async function setFactSources(db: Firestore, input: { workspaceId: string; uid: string; email?: string; facts: unknown; now?: string }, tx?: Transaction) {
  const problem = factSourcesProblem(input.facts);
  if (problem) throw new FactSourceError(400, problem);
  // inside the `savedlist.facts` command the write joins its transaction, so the facts, their audit line and the
  // command's retry record commit together
  return inTransaction(db, tx, async t => {
    const ref = db.collection('workspaces').doc(input.workspaceId);
    const workspace = (await t.get(ref)).data();
    if (!workspace) throw new FactSourceError(404, 'Workspace not found');
    const role = workspaceRole(workspace, input.uid);
    if (role !== 'owner' && role !== 'accountant') throw new FactSourceError(403, 'Only owners and accountants keep the facts');
    const now = input.now || new Date().toISOString();
    const { facts, verified } = stampFactSources(input.facts as FactSources, workspace.factSources as FactSources | undefined, input.uid, workspaceToday(workspace, now));
    const taxProfiles = await withLabelFamily(db, t, input.workspaceId, { ...workspace, factSources: facts });
    t.update(ref, { factSources: facts, ...(taxProfiles ? { taxProfiles } : {}), updatedAt: now });
    const count = (facts.books?.length || 0) + Object.values(facts.labels || {}).reduce((n, list) => n + list.length, 0);
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'FACT_SOURCES_SET', entityType: 'workspaces', entityId: input.workspaceId,
      details: { description: `Facts: ${count} kept, ${verified} verified` },
    }, { db, tx: t });
    return { facts };
  });
}
