/**
 * Tax profiles (docs/PLAN.md §6, src/areas/tax/domain/tax/profile.ts): owners and accountants keep the books' tax
 * profile and each label value's. Only the server writes them (`taxProfiles` on the workspace),
 * checked and with an audit line. Nothing is posted.
 */
import type { Firestore, Transaction } from '../../../server/db/firestore';
import { inTransaction } from '../../../server/db/inTransaction';
import { workspaceRole } from '../../../lib/periodLock';
import { taxProfilesProblem, type TaxProfiles } from '../domain/tax/profile';
import { writeServerAuditLog } from '../../../server/services/auditLogService';
import { withholdingRatesOf } from '../../purchases/public';
import { withLabelFamily } from '../../accounting/server';

export class TaxProfileError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'TaxProfileError';
  }
}

export async function setTaxProfiles(db: Firestore, input: { workspaceId: string; uid: string; email?: string; profiles: unknown }, tx?: Transaction) {
  const problem = taxProfilesProblem(input.profiles);
  if (problem) throw new TaxProfileError(400, problem);
  const sent = input.profiles as TaxProfiles;
  const asked: TaxProfiles = {
    ...(sent.books ? { books: sent.books } : {}),
    ...(sent.labels && Object.keys(sent.labels).length ? { labels: sent.labels } : {}),
  };
  // FLO-15: inside a command (a drafted step, or its replay at accept) the write joins that transaction
  return inTransaction(db, tx, async t => {
    const ref = db.collection('workspaces').doc(input.workspaceId);
    const workspace = (await t.get(ref)).data();
    if (!workspace) throw new TaxProfileError(404, 'Workspace not found');
    const role = workspaceRole(workspace, input.uid);
    if (role !== 'owner' && role !== 'accountant') throw new TaxProfileError(403, 'Only owners and accountants keep the tax profiles');
    // the named withholding rates stand beside the profiles and have a save of their own: this one never removes them
    const withholdingRates = withholdingRatesOf(workspace.taxProfiles as TaxProfiles | undefined);
    const chosen: TaxProfiles = { ...asked, ...(withholdingRates.length ? { withholdingRates } : {}) };
    const profiles = await withLabelFamily(db, t, input.workspaceId, { ...workspace, taxProfiles: chosen }) ?? chosen;
    t.update(ref, { taxProfiles: profiles, updatedAt: new Date().toISOString() });
    const labels = Object.keys(profiles.labels || {});
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'TAX_PROFILES_SET', entityType: 'workspaces', entityId: input.workspaceId,
      details: { description: `Tax profiles: ${profiles.books ? 'the books' : 'no books profile'}${labels.length ? `, ${labels.join(', ')}` : ''}` },
    }, { db, tx: t });
    return { profiles };
  });
}
