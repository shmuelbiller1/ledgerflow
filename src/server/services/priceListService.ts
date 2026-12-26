/**
 * Price lists (M-11, src/lib/priceLists.ts): owners and accountants keep the workspace's lists. Only
 * the server writes them (`priceLists` on the workspace), with new ids for new lists and an audit
 * line. A list only fills prices on new invoice and estimate lines; nothing posted changes.
 */
import crypto from 'crypto';
import type { Firestore, Transaction } from '../db/firestore';
import { inTransaction } from '../db/inTransaction';
import { workspaceRole } from '../../lib/periodLock';
import { priceListsProblem, type PriceList } from '../../lib/priceLists';
import { mergeSavedList, wholeEntry } from './savedListMerge';
import { writeServerAuditLog } from './auditLogService';

export class PriceListError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'PriceListError';
  }
}

export async function setPriceLists(db: Firestore, input: { workspaceId: string; uid: string; email?: string; lists: unknown; opened?: unknown }, tx?: Transaction) {
  // FLO-15: inside a command (a drafted step, or its replay at accept) the write joins that transaction
  return inTransaction(db, tx, async t => {
    const ref = db.collection('workspaces').doc(input.workspaceId);
    const workspace = (await t.get(ref)).data();
    if (!workspace) throw new PriceListError(404, 'Workspace not found');
    // A list with no currency prices in the book's own, and a customer is on one list per currency:
    // without a book currency that check cannot be made, so say so instead of assuming dollars
    const homeCurrency = typeof workspace.currency === 'string' ? workspace.currency : '';
    if (!homeCurrency) throw new PriceListError(400, 'Set the workspace currency before saving price lists');
    const invalid = priceListsProblem(input.lists, homeCurrency);
    if (invalid) throw new PriceListError(400, invalid);
    const role = workspaceRole(workspace, input.uid);
    if (role !== 'owner' && role !== 'accountant') throw new PriceListError(403, 'Only owners and accountants keep the price lists');
    const before = Array.isArray(workspace.priceLists) ? workspace.priceLists as PriceList[] : [];
    const next = mergeSavedList(input.opened, before, input.lists as PriceList[]);
    const problem = priceListsProblem(next, homeCurrency);
    if (problem) throw new PriceListError(400, problem);
    const known = new Set(before.map(l => l.id));
    const lists: PriceList[] = next.map(l => wholeEntry<PriceList>({
      // an id that is not one of this workspace's lists gets a new one
      id: l.id && known.has(l.id) ? l.id : `pl_${crypto.randomBytes(6).toString('hex')}`,
      name: l.name.trim(),
      // without it the prices would count as the books' own currency
      currency: l.currency || undefined,
      discountPercent: l.discountPercent || undefined,
      prices: l.prices && Object.keys(l.prices).length ? l.prices : undefined,
      customerIds: l.customerIds?.length && !l.everyone ? [...new Set(l.customerIds)] : undefined,
      everyone: l.everyone || undefined,
      from: l.from || undefined,
      until: l.until || undefined,
      code: l.code?.trim() || undefined,
      steps: l.steps?.length ? l.steps.map(({ quantity, discountPercent }) => ({ quantity, discountPercent })).sort((a, b) => a.quantity - b.quantity) : undefined,
    }));
    t.update(ref, { priceLists: lists, updatedAt: new Date().toISOString() });
    await writeServerAuditLog({
      workspaceId: input.workspaceId, uid: input.uid, email: input.email, action: 'PRICE_LISTS_SET', entityType: 'workspaces', entityId: input.workspaceId,
      details: { description: `Price lists: ${lists.map(l => l.name).join(', ') || 'none'}` },
    }, { db, tx: t });
    return { lists };
  });
}
