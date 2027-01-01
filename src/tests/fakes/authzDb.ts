/**
 * Minimal Firestore-style fake for authz unit tests. It records reads and writes so a test can
 * assert round trips and authzDecisions rows. Test-only.
 */
import type { Firestore, Transaction } from '../../server/db/firestore';

type Row = Record<string, unknown>;

export interface FakeDbHooks {
  failReadsFor?: string;
}

export class FakeAuthzDb {
  readonly docs = new Map<string, Map<string, Row>>();
  readonly added: Array<{ collection: string; data: Row }> = [];
  readonly reads: string[] = [];
  readonly writes: string[] = [];
  readonly hooks: FakeDbHooks = {};
  private nextId = 1;

  seed(collection: string, id: string, data: Row): this {
    const bucket = this.docs.get(collection) ?? new Map<string, Row>();
    bucket.set(id, data);
    this.docs.set(collection, bucket);
    return this;
  }

  collection(name: string): {
    doc: (id: string) => { get: () => Promise<{ exists: boolean; id: string; data: () => Row | undefined }>; set: (data: Row) => Promise<void> };
    add: (data: Row) => Promise<{ id: string }>;
  } {
    const collection = name;
    return {
      doc: (id: string) => ({
        id,
        path: `${collection}/${id}`,
        parent: { id: collection },
        get: async () => {
          this.reads.push(`${collection}/${id}`);
          if (this.hooks.failReadsFor === collection) throw new Error(`read failed: ${collection}`);
          const data = this.docs.get(collection)?.get(id);
          return { exists: data !== undefined, id, data: () => data };
        },
        set: async (data: Row) => {
          this.writes.push(`${collection}/${id}`);
          const bucket = this.docs.get(collection) ?? new Map<string, Row>();
          bucket.set(id, data);
          this.docs.set(collection, bucket);
          this.added.push({ collection, data });
        },
      }),
      add: async (data: Row) => {
        const id = `auto_${this.nextId++}`;
        this.writes.push(`${collection}/${id}`);
        const bucket = this.docs.get(collection) ?? new Map<string, Row>();
        bucket.set(id, data);
        this.docs.set(collection, bucket);
        this.added.push({ collection, data });
        return { id };
      },
    };
  }

  asFirestore(): Firestore {
    return this as unknown as Firestore;
  }

  decisionRows(): Row[] {
    return this.added.filter(entry => entry.collection === 'authzDecisions').map(entry => entry.data);
  }
}

/** A transaction view over the same fake database: reads go through tx.get(docRef). */
export function fakeTransaction(db: FakeAuthzDb, onWrite?: (collection: string, id: string, data: Row) => void): Transaction {
  const tx = {
    db: db.asFirestore(),
    async get(ref: { path?: string; id?: string; collection?: string; parent?: { id?: string } }) {
      const collection = ref.parent?.id ?? String(ref.path ?? '').split('/')[0];
      const id = ref.id ?? '';
      return db.collection(collection).doc(id).get();
    },
    set(ref: { parent?: { id?: string }; id?: string }, data: Row) {
      const collection = ref.parent?.id ?? 'unknown';
      const id = ref.id ?? 'generated';
      onWrite?.(collection, id, data);
      db.seed(collection, id, data);
      return tx;
    },
  };
  return tx as unknown as Transaction;
}
