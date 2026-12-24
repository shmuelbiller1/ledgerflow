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
