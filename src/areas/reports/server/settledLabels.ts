/** The settlements that stood on a day, in their order: what each took off a document, or off a credit, and under which labels when it says so. */
import type { LabelShare, OpenPart } from '../../../lib/openParts';
import type { Firestore } from '../../../server/db/firestore';
import { loadWorkspaceCollection } from '../../../server/services/registeredReportCore';

interface Row { id: string; kind?: string; date?: string; documentId?: string; documentType?: string; sourceId?: string; sourceType?: string; reversesAllocationId?: string | null; baseClearedCents?: number; baseSettledCents?: number; createdAt?: string; transactionId?: string | null; clearedLabels?: OpenPart[]; settledLabels?: OpenPart[] }
/** `base`: what it took, in the books' currency; `parts`: the same by label, where the row says it; `prefer`: the labels an older row took first */
export interface Settled { base: number; parts?: readonly OpenPart[]; prefer?: readonly LabelShare[] }
const day = (row: Row) => String(row.date || '').slice(0, 10);

export async function settledLabels(db: Firestore, workspaceId: string, asOf: string) {
  const rows = (await loadWorkspaceCollection<Row>(db, 'paymentAllocations', workspaceId)).filter(row => day(row) <= asOf).sort((a, b) => day(a).localeCompare(day(b)) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  const takenBack = new Set(rows.filter(row => row.kind === 'reversal').map(row => String(row.reversesAllocationId)));
  const settled = new Map<string, Settled[]>();
  const add = (key: string, base: number | undefined, said: OpenPart[] | undefined, older: OpenPart[] | undefined) => {
    const recorded = Array.isArray(said) && said.length > 0 && said.every(part => Number.isSafeInteger(part?.base));
    const row: Settled = { base: Number(base) || 0, ...(recorded ? { parts: said } : Array.isArray(older) ? { prefer: older } : {}) };
    const known = settled.get(key);
    if (known) known.push(row); else settled.set(key, [row]);
  };
  for (const row of rows) {
    if (row.kind === 'reversal' || takenBack.has(row.id)) continue;
    add(`${row.documentType}/${row.documentId}`, row.baseClearedCents, row.clearedLabels, row.clearedLabels);
    if (row.sourceType === 'creditNote' || row.sourceType === 'vendorCredit') add(`${row.sourceType}/${row.sourceId}`, row.baseSettledCents, row.settledLabels, row.transactionId ? undefined : row.clearedLabels);
  }
  return (type: 'invoice' | 'bill' | 'creditNote' | 'vendorCredit', id: string): readonly Settled[] => settled.get(`${type}/${id}`) ?? [];
}

/** What was paid back of a credit up to a day and had not been taken back by then. */
export function paidBack(refunds: ReadonlyArray<{ entryId: string; date: string; baseTakenCents: number; parts: readonly OpenPart[] }>, asOf: string): Settled[] {
  const known = refunds.filter(refund => refund.date <= asOf), takenBack = new Set(known.filter(refund => refund.baseTakenCents < 0).map(refund => refund.entryId));
  return known.filter(refund => !takenBack.has(refund.entryId)).map(refund => ({ base: refund.baseTakenCents, parts: refund.parts }));
}
