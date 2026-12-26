import crypto from 'node:crypto';
import type { Firestore, Transaction } from '../../../server/db/firestore';
import { inTransaction } from '../../../server/db/inTransaction';
import { writeServerAuditLog } from '../../../server/services/auditLogService';
import { mergeSavedList, wholeEntry } from '../../../server/services/savedListMerge';
import { TaxProfileError } from '../../../server/services/taxProfileService';
import { workspaceRole } from '../../../lib/periodLock';
import type { TaxProfiles } from '../../../lib/tax/profile';
import { withholdingRatesOf, withholdingRatesProblem, type WithholdingRate } from '../domain/withholdingRates';

/** CA-18: owners and accountants keep the named withholding rates. Only the list changes, never the profiles it stands with; nothing is posted. */
export async function setWithholdingRates(db: Firestore, input: { workspaceId: string; uid: string; email?: string; rates: unknown; opened?: unknown }, tx?: Transaction) {
  const invalid = withholdingRatesProblem(input.rates);
  if (invalid) throw new TaxProfileError(400, invalid);
  return inTransaction(db, tx, async t => {
    const ref = db.collection('workspaces').doc(input.workspaceId);
    const workspace = (await t.get(ref)).data();
    if (!workspace) throw new TaxProfileError(404, 'Workspace not found');
    const role = workspaceRole(workspace, input.uid);
    if (role !== 'owner' && role !== 'accountant') throw new TaxProfileError(403, 'Only owners and accountants keep the tax profiles');
    const kept = workspace.taxProfiles as TaxProfiles | undefined;
    const before = withholdingRatesOf(kept);
    const next = mergeSavedList(input.opened, before, input.rates as WithholdingRate[]);
    const problem = withholdingRatesProblem(next);
    if (problem) throw new TaxProfileError(400, problem);
    const known = new Set(before.map(rate => rate.id));
    const rates = next.map(rate => wholeEntry<WithholdingRate>({
      id: known.has(rate.id) ? rate.id : `wr_${crypto.randomBytes(6).toString('hex')}`,
      name: rate.name.trim(), ratePercent: rate.ratePercent, yearlyFromCents: rate.yearlyFromCents,
    }));
    const { withholdingRates: _before, ...others } = kept ?? {};
    const profiles: TaxProfiles = { ...others, ...(rates.length ? { withholdingRates: rates } : {}) };
    t.update(ref, { taxProfiles: profiles, updatedAt: new Date().toISOString() });
    const names = rates.map(rate => `${rate.name} ${rate.ratePercent}%`).join(', ');
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'WITHHOLDING_RATES_SET', entityType: 'workspaces', entityId: input.workspaceId,
      details: { description: names ? `Withholding rates: ${names}` : 'Withholding rates: none' },
    }, { db, tx: t });
    return { profiles };
  });
}
