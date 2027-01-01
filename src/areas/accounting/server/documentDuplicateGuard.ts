import type { Firestore } from '../../../server/db/firestore';
import { findDuplicate, normalizeDocumentNumber, type DuplicateCandidate, type DuplicateMatch } from './duplicateDetector';

type Tx = Parameters<Parameters<Firestore['runTransaction']>[0]>[0];
type Reader = Pick<Tx, 'get'>;
type DocumentCollection = 'invoices' | 'bills' | 'creditNotes' | 'vendorCredits';

export const duplicateFieldsOf = (collection: DocumentCollection): readonly string[] => collection === 'invoices'
  ? ['number', 'status']
  : ['vendorId', 'vendorName', 'number', 'amountCents', 'date', 'issueDate', 'currency', 'status'];

export const effectiveBillDay = (document: Record<string, unknown>, today: string): string =>
  String(document.date || document.issueDate || today || '').trim().slice(0, 10);

export function documentTouchesDuplicateFields(
  collection: DocumentCollection,
  data: Record<string, unknown>,
  existing?: Record<string, unknown> | null,
): boolean {
  if (collection === 'invoices') {
    if (!('number' in data)) return false;
    if (!existing) return true;
    return normalizeDocumentNumber(data.number) !== normalizeDocumentNumber(existing.number);
  }
  return duplicateFieldsOf(collection).some(field => field in data);
}

/** A bill or invoice is checked for a duplicate before posting and again inside the write transaction. */
export function documentDuplicateCandidate(
  collection: DocumentCollection,
  docId: string,
  document: Record<string, unknown>,
  homeCurrency: unknown,
  today: string,
): DuplicateCandidate | null {
  if (collection === 'invoices') {
    const metadata = document.metadata && typeof document.metadata === 'object' ? document.metadata as Record<string, unknown> : undefined;
    const sourceId = typeof metadata?.convertedFromEstimateId === 'string' ? metadata.convertedFromEstimateId.trim() : '';
    return { kind: 'invoice', id: docId, number: document.number, status: document.status, ...(sourceId ? { sourceId } : {}) };
  }
  if (collection === 'bills') {
    const date = effectiveBillDay(document, today);
    return {
      kind: 'bill', id: docId, vendorId: document.vendorId, vendorName: document.vendorName,
      number: document.number, amountCents: document.amountCents, date,
      issueDate: document.issueDate ?? document.date ?? date, currency: document.currency, homeCurrency,
      status: document.status, today,
    };
  }
  return null;
}

/** Ask the detector with the indexed candidate fields; a null collection is not checked. */
export async function findDocumentDuplicate(
  db: Firestore,
  workspaceId: string,
  collection: DocumentCollection,
  docId: string,
  document: Record<string, unknown>,
  homeCurrency: unknown,
  today: string,
  reader: Reader | null = null,
): Promise<DuplicateMatch | null> {
  const candidate = documentDuplicateCandidate(collection, docId, document, homeCurrency, today);
  return candidate ? findDuplicate(db, workspaceId, candidate, reader) : null;
}
