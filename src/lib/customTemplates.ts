import { collection, getDocs, limit, query, where } from './db/firestore';
import { db } from '../firebase';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { CustomTemplate } from '../types';

/** Reads the person's own account templates into the store. `stillHere`: false once another person or set of books is open. */
export async function loadCustomTemplates(uid: string, stillHere: () => boolean = () => true): Promise<void> {
  const found = await getDocs(query(collection(db, 'customTemplates'), where('uid', '==', uid), limit(500)));
  if (!stillHere()) return;
  const store = useLedgerStore.getState();
  store.setCollectionTruncated('customTemplates', found.docs.length >= 500);
  store.setCustomTemplates(found.docs.map(doc => ({ id: doc.id, ...doc.data() } as CustomTemplate)));
}
