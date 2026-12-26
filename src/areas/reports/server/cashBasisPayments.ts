import type { Firestore } from '../../../server/db/firestore';
import type { CashBasisPayment } from '../../../server/reports/cashBasis';

/** The payments of the books, each with the days on which an advance was used on a document. */
export async function loadCashBasisPayments(db: Firestore, workspaceId: string): Promise<CashBasisPayment[]> {
  const payments = (await db.collection('payments').where('workspaceId', '==', workspaceId).get()).docs.map(d => ({ ...d.data(), id: d.id }) as CashBasisPayment);
  const advanceRows = (await db.collection('paymentAllocations').where('workspaceId', '==', workspaceId).where('kind', '==', 'advance_application').get())
    .docs.map(d => d.data() as { sourceId?: string; documentId?: string; documentType?: 'invoice' | 'bill'; date?: string });
  const applicationsByPayment = new Map<string, CashBasisPayment['applications']>();
  for (const r of advanceRows) {
    if (!r.sourceId || !r.documentId || !r.date) continue;
    const list = applicationsByPayment.get(r.sourceId) ?? [];
    list.push({ documentId: r.documentId, documentType: r.documentType || 'invoice', date: r.date });
    applicationsByPayment.set(r.sourceId, list);
  }
  for (const p of payments) {
    const applications = applicationsByPayment.get(p.id);
    if (applications) p.applications = applications;
  }
  return payments;
}
