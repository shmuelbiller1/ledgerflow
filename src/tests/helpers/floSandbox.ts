/**
 * The shared fixture for the FLO-15 area tests: one workspace, a small chart of accounts, and one open sandbox,
 * with the helpers each area test needs (draft a step, accept it, read a row from the draft or the live books).
 *
 * The tests are deliberately small and separate; this file holds the part that would otherwise be copied into
 * each of them. A test that needs a different shape can still build its own rows on top of what this returns.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import type { RequestUser, UserRequest } from '../../server/auth/requestUser';
import { openSandbox, reviewSandbox, type SandboxReviewIntent } from '../../server/commands/sandboxReview';
import type { Firestore } from '../../server/db/firestore';

/** A step read back by its command, since a later add re-lists the earlier steps and their order is not the point. */
export function stepOf(review: Awaited<ReturnType<typeof reviewSandbox>>, command: string) {
  const step = review.steps.find(row => row.command === command);
  assert.ok(step, `${command} is in the draft`);
  return step;
}

export const ACCOUNTS: ReadonlyArray<readonly [string, string, string, string]> = [
  ['bank', 'Bank', 'asset', 'Cash'],
  ['sales', 'Sales', 'revenue', 'Revenue'],
  ['rent', 'Rent', 'expense', 'Operating'],
];

export interface SandboxFixture {
  workspaceId: string;
  id: (name: string) => string;
  owner: RequestUser;
  /** a person signed in with two-step verification: a high-risk step cannot be accepted without it */
  confirmed: RequestUser;
  sandboxId: string;
  draft: Firestore;
  change: (intent: SandboxReviewIntent, user?: RequestUser) => Promise<Awaited<ReturnType<typeof reviewSandbox>>>;
  add: (command: string, input: unknown) => Promise<Awaited<ReturnType<typeof reviewSandbox>>>;
  data: (path: string, db?: Firestore) => Promise<Record<string, unknown> | undefined>;
  count: (table: string, db?: Firestore) => Promise<number>;
}

/**
 * Builds the fixture and registers its cleanup on the test context: the sandbox, the rows in `tables` and the
 * workspace are removed afterwards, so a run leaves nothing behind.
 */
export async function sandboxFixture(live: Firestore, t: TestContext, options: {
  prefix: string;
  /** the workspace row's extra fields (alerts, closeSteps, … a test needs before it starts) */
  workspace?: Record<string, unknown>;
  /** extra tables to clean up beyond the ones every area test writes */
  tables?: readonly string[];
}): Promise<SandboxFixture> {
  const workspaceId = `${options.prefix}-${randomUUID()}`;
  const id = (name: string) => `${workspaceId}-${name}`;
  const owner: RequestUser = { uid: id('owner'), email: 'owner@example.test' };
  const confirmed: RequestUser = { ...owner, aal: 'aal2' };
  t.after(async () => {
    await live.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [workspaceId]);
    for (const table of [...new Set(['auditLogs', 'transactions', 'chartAccounts', ...(options.tables ?? [])])]) {
      await live.pool.query(`delete from public."${table}" where workspace_id = $1`, [workspaceId]).catch(() => undefined);
    }
    await live.doc(`workspaces/${workspaceId}`).delete();
  });
  await live.doc(`workspaces/${workspaceId}`).create({
    uid: owner.uid, name: 'FLO-15 area', members: [owner.uid], currency: 'USD', timezone: 'UTC', rolloutControls: { review: { enabled: true }, ingestion: { enabled: true }, jobs: { enabled: true }, externalClient: { enabled: true }, bulkApproval: { enabled: true } }, ...options.workspace,
  });
  for (const [key, name, type, category] of ACCOUNTS) {
    await live.doc(`chartAccounts/${id(key)}`).create({ id: id(key), workspaceId, name, type, category, code: key, currency: 'USD' });
  }
  const sandbox = await openSandbox({ user: owner } as UserRequest, workspaceId, live);
  const scope = { workspaceId, sandboxId: sandbox.id };
  const change = (intent: SandboxReviewIntent, user: RequestUser = owner) =>
    reviewSandbox({ user } as UserRequest, scope, intent, live);
  return {
    workspaceId, id, owner, confirmed, sandboxId: sandbox.id,
    draft: live.forSandbox(sandbox.id),
    change,
    add: (command, input) => change({ kind: 'add', command, input }),
    data: async (path, db = live) => (await db.doc(path).get()).data() as Record<string, unknown> | undefined,
    count: async (table, db = live) => (await db.collection(table).where('workspaceId', '==', workspaceId).count().get()).data().count,
  };
}
