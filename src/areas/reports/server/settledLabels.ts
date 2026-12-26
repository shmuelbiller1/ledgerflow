/** The settlements that stood on a day, in their order: what each took off a document, or off a credit, and under which labels when it says so. */
import type { OpenPart } from '../../../lib/openParts';
import type { Firestore } from '../../../server/db/firestore';
import { loadWorkspaceCollection } from '../../../server/services/registeredReportCore';

interface Row { id: string; kind?: string; date?: string; documentId?: string; documentType?: string; sourceId?: string; sourceType?: string; reversesAllocationId?: string | null; baseClearedCents?: number; baseSettledCents?: number; clearedLabels?: OpenPart[]; settledLabels?: OpenPart[] }
/** `base`: what it took, in the books' currency; `parts`: the same by label, where the row says it */
export interface Settled { base: number; parts?: readonly OpenPart[] }
const day = (row: Row) => String(row.date || '').slice(0, 10);

export async function settledLabels(db: Firestore, workspaceId: string, asOf: string) {
  const rows = (await loadWorkspaceCollection<Row>(db, 'paymentAllocations', workspaceId)).filter(row => day(row) <= asOf).sort((a, b) => day(a).localeCompare(day(b)));
  const takenBack = new Set(rows.filter(row => row.kind === 'reversal').map(row => String(row.reversesAllocationId)));
  const settled = new Map<string, Settled[]>();
  const add = (key: string, base: number | undefined, parts: OpenPart[] | undefined) => {
    const row = { base: Number(base) || 0, ...(Array.isArray(parts) && parts.every(part => Number.isSafeInteger(part?.base)) ? { parts } : {}) };
    const known = settled.get(key);
    if (known) known.push(row); else settled.set(key, [row]);
  };
  for (const row of rows) {
    if (row.kind === 'reversal' || takenBack.has(row.id)) continue;
    add(`${row.documentType}/${row.documentId}`, row.baseClearedCents, row.clearedLabels);
    if (row.sourceType === 'creditNote' || row.sourceType === 'vendorCredit') add(`${row.sourceType}/${row.sourceId}`, row.baseSettledCents, row.settledLabels);
  }
  return (type: 'invoice' | 'bill' | 'creditNote' | 'vendorCredit', id: string): readonly Settled[] => settled.get(`${type}/${id}`) ?? [];
}
