import type { DocumentData, Firestore } from '../db/firestore';
import { postedControl } from '../../lib/postedControl';
import { liveDocumentPostings } from '../../services/ledgerPost/postingCore';
import type { ChartAccount, Transaction } from '../../types';

type Reads = { get: (q: never) => Promise<{ docs: Array<{ id: string; data: () => DocumentData | undefined }> }> };

/** `postedControl` of a stored invoice or bill: its entries in force are read inside the caller's transaction, before any write. */
export async function documentControl(db: Firestore, t: unknown, workspaceId: string, kind: 'invoice' | 'bill', id: string, document: DocumentData, accounts: ChartAccount[]): Promise<ChartAccount | undefined> {
  const query = db.collection('transactions').where('workspaceId', '==', workspaceId).where(`metadata.${kind}Id`, '==', id);
  const entries = (await (t as Reads).get(query as never)).docs.map(d => ({ ...(d.data() || {}), id: d.id }) as Transaction);
  return postedControl(liveDocumentPostings(entries, () => true), accounts, document);
}

/** The same for many documents of one kind, with one read: document id → the account its own entry put it on. */
export async function documentControls(db: Firestore, t: unknown, workspaceId: string, kind: 'invoice' | 'bill', documents: DocumentData[], accounts: ChartAccount[]): Promise<Map<string, ChartAccount>> {
  const found = new Map<string, ChartAccount>();
  if (!documents.length) return found;
  const query = db.collection('transactions').where('workspaceId', '==', workspaceId).where(`metadata.${kind}Id`, 'in', documents.map(d => String(d.id)));
  const entries = new Map<string, Transaction[]>();
  for (const d of (await (t as Reads).get(query as never)).docs) {
    const entry = { ...(d.data() || {}), id: d.id } as Transaction;
    const id = String(entry.metadata?.[`${kind}Id`]);
    entries.set(id, [...(entries.get(id) || []), entry]);
  }
  for (const document of documents) {
    const control = postedControl(liveDocumentPostings(entries.get(String(document.id)) || [], () => true), accounts, document);
    if (control) found.set(String(document.id), control);
  }
  return found;
}
