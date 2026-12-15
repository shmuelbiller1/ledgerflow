/**
 * The in-memory transactional database the server tests run against: documents are kept in a map,
 * a `runTransaction` copies them, hands the copy to the callback and keeps it only when the callback
 * returns (so a refusal leaves the first copy untouched, as Firestore does). With `serialize` the
 * transactions run one after another, which is how a concurrency test proves numbering has no gaps.
 */
import type { TestDocument, TestDocumentReference, TestQueryReference, TestSnapshot, TestTransaction } from './mockTypes';

function queryCollection(source: Map<string, TestDocument>, collectionName: string, filters: TestQueryReference['filters']): TestSnapshot[] {
  const prefix = `${collectionName}/`;
  return [...source.entries()]
    .filter(([key, document]) => key.startsWith(prefix) && filters.every(({ field, op, value }) => op === '==' && document[field] === value))
    .map(([key, document]) => {
      const id = key.slice(prefix.length);
      return { exists: true, id, data: () => JSON.parse(JSON.stringify(document)) };
    });
}

export interface MockTransactionalDbOptions {
  /** Run one transaction at a time, in call order (the numbering series test needs this). */
  serialize?: boolean;
}

export class MockTransactionalDb {
  public data: Map<string, TestDocument> = new Map();
  private transactionQueue: Promise<unknown> = Promise.resolve();
  private readonly serialize: boolean;

  constructor(options: MockTransactionalDbOptions = {}) {
    this.serialize = options.serialize === true;
  }

  collection(collName: string): { doc(docId?: string): TestDocumentReference & { get(): Promise<TestSnapshot> } } {
    const makeQuery = (filters: TestQueryReference['filters'] = []): TestQueryReference => ({
      kind: 'query',
      collectionName: collName,
      filters,
      where(field: string, op: string, value: unknown) { return makeQuery([...filters, { field, op, value }]); },
      get: async () => {
        const docs = queryCollection(this.data, collName, filters);
        return { docs, size: docs.length };
      },
    } as TestQueryReference);
    return {
      where: (field: string, op: string, value: unknown) => makeQuery().where(field, op, value),
      doc: (docId?: string) => {
        const id = docId || `id_${Math.random().toString(36).substring(2, 9)}`;
        const key = `${collName}/${id}`;
        return {
          id,
          key,
          get: async (): Promise<TestSnapshot> => {
            const val = this.data.get(key);
            return { exists: val !== undefined, id, data: () => val ? JSON.parse(JSON.stringify(val)) : undefined };
          }
        };
      }
    } as unknown as { doc(docId?: string): TestDocumentReference & { get(): Promise<TestSnapshot> } };
  }

  async runTransaction<T>(updateFunction: (tx: TestTransaction) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const snapshotMap = new Map<string, TestDocument>();
      for (const [k, v] of this.data.entries()) {
        snapshotMap.set(k, JSON.parse(JSON.stringify(v)));
      }

      const tx = {
        get: async (target: TestDocumentReference | TestQueryReference): Promise<TestSnapshot | { docs: TestSnapshot[]; size: number }> => {
          if ('kind' in target && target.kind === 'query') {
            const docs = queryCollection(snapshotMap, target.collectionName, target.filters);
            return { docs, size: docs.length };
          }
          const docRef = target as TestDocumentReference;
          const val = snapshotMap.get(docRef.key);
          return { exists: val !== undefined, id: docRef.id, data: () => val ? JSON.parse(JSON.stringify(val)) : undefined };
        },
        update: (docRef: TestDocumentReference, updates: TestDocument) => {
          const current = snapshotMap.get(docRef.key) || {};
          snapshotMap.set(docRef.key, { ...current, ...updates });
        },
        set: (docRef: TestDocumentReference, newData: TestDocument) => {
          snapshotMap.set(docRef.key, newData);
        },
        create: (docRef: TestDocumentReference, newData: TestDocument) => {
          snapshotMap.set(docRef.key, newData);
        },
        delete: (docRef: TestDocumentReference) => {
          snapshotMap.delete(docRef.key);
        },
        getAll: async (...docRefs: TestDocumentReference[]): Promise<TestSnapshot[]> =>
          docRefs.map(ref => {
            const val = snapshotMap.get(ref.key);
            return { exists: val !== undefined, id: ref.id, data: () => val ? JSON.parse(JSON.stringify(val)) : undefined };
          })
      } as unknown as TestTransaction;

      const res = await updateFunction(tx);
      this.data = snapshotMap;
      return res;
    };

    if (!this.serialize) return run();
    const resultPromise = this.transactionQueue.then(run);
    this.transactionQueue = resultPromise.catch(() => {});
    return resultPromise;
  }

  getDocData(collName: string, docId: string) {
    const val = this.data.get(`${collName}/${docId}`);
    return val ? JSON.parse(JSON.stringify(val)) : undefined;
  }

  getCollectionDocs(collName: string) {
    const docs: TestDocument[] = [];
    const prefix = `${collName}/`;
    for (const [k, v] of this.data.entries()) {
      if (k.startsWith(prefix)) docs.push(JSON.parse(JSON.stringify(v)));
    }
    return docs;
  }
}
