import type { Firestore, Transaction } from '../pgFirestore';
import { runCommandStage, type StageOptions, type StageState } from './commandStage';
import { enterSandbox, indexReads } from './sandbox';
import type { Runner } from './sql';

/** Not a command handler capability. Only the sandbox coordinator receives this symbol-backed batch. */
export const sandboxBatch = Symbol('sandboxBatch');

export interface SandboxBatchOptions {
  /**
   * The batch only drafts: it may not write the live books. It then reads one snapshot (REPEATABLE READ) instead of
   * running SERIALIZABLE, whose page-wide locks made drafts of unrelated workspaces stop each other (#1470 H10). The
   * draft's own row keeps two saves of one draft apart: the later one meets a changed row and starts again.
   */
  draftOnly?: boolean;
}

/** Thrown by a draft-only batch whose result depends on what other drafts save meanwhile; it runs again SERIALIZABLE. */
export class SerializableBatchNeeded extends Error {}

type TransactionFactory = (db: Firestore, state: StageState) => Transaction;
export type SandboxBatch = ReturnType<typeof createSandboxBatch>;

export function createSandboxBatch(live: Firestore, runner: Runner, transaction: TransactionFactory,
  connectDraft: (db: Firestore, active: boolean) => void, draftOnly = false) {
  const stage = <R>(db: Firestore, options: StageOptions, work: (tx: Transaction) => Promise<R>) => {
    const state = { failure: undefined };
    return runCommandStage(db, runner, transaction(db, state), state, options, work);
  };
  return {
    runner,
    draftOnly,
    async live<R>(options: StageOptions, work: (db: Firestore, tx: Transaction) => Promise<R>) {
      if (draftOnly) throw new Error('A draft-only batch cannot write the live books');
      // The live books are large and plan normally; the draft tables around them are read by index (`indexReads`).
      await runner.query('set local enable_seqscan to default');
      const result = await stage(live, options, tx => work(live, tx));
      await indexReads(runner);
      return result;
    },
    async draft<R>(id: string, work: (phase: DraftPhase) => Promise<R>): Promise<R> {
      const db = live.forSandbox(id);
      await enterSandbox(runner, id);
      connectDraft(db, true);
      try {
        const result = await work({ runner, stage: (options, call) => stage(db, options, tx => call(db, tx)) });
        await runner.query('set local role none');
        await runner.query("select set_config('lf.sandbox_id', '', true)");
        return result;
      } finally {
        // A failed role-scoped query must escape to the outer transaction's rollback.
        connectDraft(db, false);
      }
    },
  };
}

export interface DraftPhase {
  runner: Runner;
  stage<R>(options: StageOptions, work: (db: Firestore, tx: Transaction) => Promise<R>): ReturnType<typeof runCommandStage<R>>;
}
