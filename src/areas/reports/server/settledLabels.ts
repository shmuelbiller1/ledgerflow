/** What settlements say they took off a document, or off a credit, under each label, up to a day (`clearedLabels`, `settledLabels`). */
import type { Firestore } from '../../../server/db/firestore';
import { loadWorkspaceCollection } from '../../../server/services/registeredReportCore';

export interface TakenPart { base: number; dimensions?: Record<string, string> }
interface Row { id: string; kind?: string; date?: string; documentId?: string; documentType?: string; sourceId?: string; sourceType?: string; reversesAllocationId?: string | null; clearedLabels?: TakenPart[]; settledLabels?: TakenPart[] }

export async function settledLabels(db: Firestore, workspaceId: string, asOf: string) {
  const rows = await loadWorkspaceCollection<Row>(db, 'paymentAllocations', workspaceId);
  const byId = new Map(rows.map(row => [row.id, row]));
  const documents = new Map<string, TakenPart[]>(), credits = new Map<string, TakenPart[]>();
  const add = (to: Map<string, TakenPart[]>, key: string, parts: TakenPart[] | undefined, sign: 1 | -1) => {
    // a row that does not say it leaves the sum short, so the reader shares what is open instead
    const said = (Array.isArray(parts) ? parts : []).filter(part => Number.isSafeInteger(part?.base)).map(part => ({ base: sign * part.base, ...(part.dimensions ? { dimensions: part.dimensions } : {}) }));
    to.set(key, [...(to.get(key) ?? []), ...said]);
  };
  for (const row of rows) {
    if (String(row.date || '').slice(0, 10) > asOf) continue;
    // a reversal gives back what its row took
    const of = row.kind === 'reversal' ? byId.get(String(row.reversesAllocationId)) : row;
    if (!of) continue;
    const sign = row.kind === 'reversal' ? -1 : 1;
    add(documents, `${of.documentType}/${of.documentId}`, of.clearedLabels, sign);
    if (of.sourceType === 'creditNote' || of.sourceType === 'vendorCredit') add(credits, `${of.sourceType}/${of.sourceId}`, of.settledLabels, sign);
  }
  return {
    offDocument: (type: 'invoice' | 'bill', id: string) => documents.get(`${type}/${id}`) ?? [],
    offCredit: (type: 'creditNote' | 'vendorCredit', id: string) => credits.get(`${type}/${id}`) ?? [],
  };
}
