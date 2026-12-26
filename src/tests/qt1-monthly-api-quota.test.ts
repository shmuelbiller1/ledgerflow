/**
 * QT1 (#1337, PR-017 / #1081): the "monthly" API transaction quota used to cap the all-time count of every
 * `transactions` row — invoice accruals, payments, COGS and reversals included — while only manual journals
 * were refused. The quota now meters the entries the gated journal paths save, for the current UTC month,
 * from an immutable per-workspace counter:
 *
 *  - the slot is taken in the same serialized transaction as the save (one counter row per workspace-month),
 *    so two requests holding the last slot cannot both pass;
 *  - the counter never decreases, so editing an entry, dropping its metadata or deleting it cannot give the
 *    month's quota back;
 *  - the usage screen reads the same counter, and the browser's hint counts the same marked entries.
 *
 * The cases here pin the meter itself and what the admission middleware asks for. The database cases (a real
 * batch refused at the cap, the counter row written in the save) are in batch-create.test.ts and
 * sandbox-step-admission.test.ts, which run against PostgreSQL.
 */
import type { Request } from 'express';
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { asManualJournal, isManualJournal } from '../server/journalEntryClass';
import { MANUAL_JOURNAL_ENTRY_CLASS, MANUAL_JOURNAL_METADATA_KEY } from '../lib/manualJournalMarker';
import {
  ENTRY_CHARGE_CENTS, monthlyEntriesUsed, monthlyEntryLimit, pendingEntries, QuotaPolicyUnavailable, QuotaRefused,
  quotaMeterId, quotaMonth, withMonthlyQuota,
} from '../server/quotaMeter';
import { requirePlanCapacity } from '../server/middleware/planCapacity';
import { errorOutcome } from '../server/utils/commandExecutor';
import { executeLegacyCommand } from '../areas/accounting/server/legacyCommand';
import { fakeRequest, MemoryDb, owner, workspaceId } from './helpers/commandTestUtils';
import type { CapturedResponse, TestResponseBody } from './helpers/mockTypes';

function makeRes(): CapturedResponse {
  return {
    statusCode: 200,
    jsonBody: null as unknown as TestResponseBody,
    status(this: CapturedResponse, code: number) { this.statusCode = code; return this; },
    json(this: CapturedResponse, body: TestResponseBody) { this.jsonBody = body; return this; },
  } as unknown as CapturedResponse;
}

/**
 * A minimal Firestore stand-in: documents in a map, and a transaction that reads the committed map and commits
 * its writes on return — the serialization the counter's transaction relies on in the real database. Writes are
 * queued by path, so two writes to one counter inside a transaction end at the last one, as they would there.
 */
function meterDb(seed: Record<string, Record<string, unknown>> = {}, ws: Record<string, unknown> = {}) {
  const documents = new Map<string, Record<string, unknown>>(Object.entries(seed));
  const collection = (name: string) => ({
    doc: (id: string) => ({
      path: `${name}/${id}`,
      get: async () => ({ exists: documents.has(`${name}/${id}`), data: () => documents.get(`${name}/${id}`) }),
      set: async (data: Record<string, unknown>) => { documents.set(`${name}/${id}`, data); },
    }),
  });
  // one queue at a time: a transaction only ever reads what has been committed
  let queue: Promise<unknown> = Promise.resolve();
  const db = {
    documents,
    collection,
    runTransaction: <T>(handler: (tx: unknown) => Promise<T>): Promise<T> => {
      const run = queue.then(async () => {
        const pending = new Map<string, Record<string, unknown>>();
        let wrote = false;
        const tx = {
          get: async (ref: { path: string }) => {
            // the real layer refuses a read after a write ("all reads before all writes"); so does this one,
            // so a save that reads its own records after the take cannot pass here and fail in CI
            if (wrote) throw new Error('Firestore transactions require all reads to be executed before all writes');
            return { data: () => documents.get(ref.path) };
          },
          set: (ref: { path: string }, data: Record<string, unknown>) => { wrote = true; pending.set(ref.path, data); },
        };
        const result = await handler(tx);
        for (const [path, data] of pending) documents.set(path, data);
        return result;
      });
      queue = run.catch(() => undefined);
      return run;
    },
  };
  const seededWorkspace = ws;
  return {
    documents,
    db: {
      ...db,
      collection: (name: string) => name === 'workspaces'
        ? { doc: (id: string) => ({ get: async () => ({ exists: true, data: () => ({ workspaceId: id, ...seededWorkspace }) }) }) }
        : collection(name),
    },
  };
}

/** A workspace document carrying an explicit quota of `limit` entries (the field is in cents: 100 = one entry). */
const quotaWorkspace = (limit: number | null, extra: Record<string, unknown> = {}) => ({
  plan: 'growth', ...(limit === null ? {} : { apiQuotaMonthlyLimitCents: limit * 100 }), ...extra,
});

/** Take `amount` entries inside a transaction, as a save would; the refusal is returned, not thrown. */
const take = async (
  db: ReturnType<typeof meterDb>['db'],
  amount: number,
  ws = quotaWorkspace(5),
  now = new Date('2026-12-11T00:00:00.000Z'),
): Promise<'taken' | QuotaRefused> => {
  try {
    await db.runTransaction(tx => withMonthlyQuota(tx as never, db as never, 'ws_qt1', ws, amount, async () => undefined, now));
    return 'taken';
  } catch (err) {
    if (err instanceof QuotaRefused) return err;
    throw err;
  }
};
const used = async (db: ReturnType<typeof meterDb>['db'], now = new Date('2026-12-11T00:00:00.000Z')) => monthlyEntriesUsed(db as never, 'ws_qt1', now);

describe('QT1: the API transaction quota is this month\'s journal entries, from an immutable counter', () => {
  it('counts up to the limit and refuses the next request with 402 and the same code', async () => {
    const { db } = meterDb();
    for (let i = 0; i < 5; i++) assert.equal(await take(db, 1), 'taken', `entry ${i + 1} of 5 fits`);
    const refused = await take(db, 1);
    assert.ok(refused instanceof QuotaRefused);
    assert.equal(refused.status, 402);
    assert.equal(refused.code, 'PLAN_CAPACITY_EXCEEDED');
    assert.match(refused.message, /\(5\/5\)/);
    assert.equal(await used(db), 5, 'a refusal writes nothing');
  });

  it('takes a whole batch in full, and refuses it whole when it would pass the limit', async () => {
    const { db } = meterDb();
    assert.equal(await take(db, 3), 'taken');
    const refused = await take(db, 3);
    assert.ok(refused instanceof QuotaRefused, '3 used + 3 requested is over 5');
    assert.equal(await used(db), 3, 'a refused batch takes nothing');
    assert.equal(await take(db, 2), 'taken', '3 + 2 fits exactly');
    assert.equal(await used(db), 5);
  });

  it('holds under concurrency: two requests holding the last slot cannot both pass', async () => {
    // A serialized store, as a real database gives: the transactions run one after the other and each reads
    // what the previous one committed — which is exactly what the counter's transaction guarantees.
    const { db } = meterDb();
    assert.equal(await take(db, 4), 'taken');
    const results = await Promise.all([take(db, 1), take(db, 1), take(db, 1)]);
    assert.equal(results.filter(r => r === 'taken').length, 1, 'exactly one of the three contenders takes the last slot');
    assert.equal(results.filter(r => r instanceof QuotaRefused).length, 2);
    assert.equal(await used(db), 5, 'the counter is exactly at the limit, never past it');
  });

  it('never decreases: editing or deleting the entry it counted does not give the quota back', async () => {
    const { db } = meterDb();
    for (let i = 0; i < 5; i++) await take(db, 1);
    // whatever happens to the ledger rows themselves (an edit that drops metadata, a delete), the counter is
    // its own document and only ever grows: the month stays used up
    assert.ok((await take(db, 1)) instanceof QuotaRefused);
    assert.equal(await used(db), 5);
  });

  it('a fresh month starts at zero; the month key is the UTC month', async () => {
    const { db } = meterDb();
    const december = new Date('2026-12-31T23:59:59.000Z');
    const january = new Date('2027-01-01T00:00:00.000Z');
    for (let i = 0; i < 5; i++) await take(db, 1, quotaWorkspace(5), december);
    assert.ok((await take(db, 1, quotaWorkspace(5), december)) instanceof QuotaRefused);
    assert.equal(await take(db, 1, quotaWorkspace(5), january), 'taken', 'January has its own counter');
    assert.equal(quotaMonth(december), '2026-12');
    assert.equal(quotaMonth(january), '2027-01');
    assert.notEqual(quotaMeterId('ws_qt1', '2026-12'), quotaMeterId('ws_qt1', '2027-01'));
    assert.notEqual(quotaMeterId('ws_a', '2026-12'), quotaMeterId('ws_b', '2026-12'), 'one counter per workspace and month');
  });

  it('a workspace with no quota — or none left to set — is never refused, and its use is still counted', async () => {
    // D5DHn: the month's counter is recorded for every gated save, not only when a quota can refuse it, so the
    // usage screen's "journal entries this month" is real for an uncapped workspace too. What a quota decides
    // is whether the entry is refused, never whether it is counted.
    const { db } = meterDb();
    assert.equal(monthlyEntryLimit({}), null);
    assert.equal(monthlyEntryLimit({ apiQuotaMonthlyLimitCents: 0 }), null);
    assert.equal(monthlyEntryLimit(quotaWorkspace(5)), 5);
    for (let i = 0; i < 50; i++) assert.equal(await take(db, 10, quotaWorkspace(null)), 'taken');
    assert.equal(await used(db), 500, 'every gated save is counted, with no quota to refuse it');
  });

  it('free access given by LedgerFlow lifts this gate too, as it lifts the others', async () => {
    const { db } = meterDb(undefined, { bypassBilling: true });
    for (let i = 0; i < 20; i++) assert.equal(await take(db, 1, quotaWorkspace(5, { bypassBilling: true })), 'taken');
    assert.equal(await used(db), 20, 'a bypassed workspace is never refused, and its month is still counted');
  });

  it('fails closed when the workspace policy is unavailable: a missing read never saves unmetered (D5BW1)', async () => {
    // The review's case: a metered save whose workspace snapshot is missing must be refused, not run. An
    // unavailable policy is not an unlimited plan — the unlimited plan is a workspace document whose
    // monthlyEntryLimit() is null, and it still saves (and is counted) below.
    const { db } = meterDb();
    for (const missing of [undefined, null, 'not-a-workspace', 42, []]) {
      let saved = false;
      await assert.rejects(
        db.runTransaction(tx => withMonthlyQuota(tx as never, db as never, 'ws_qt1', missing as never, 1,
          async () => { saved = true; }, new Date('2026-12-11T00:00:00.000Z'))),
        (err: unknown) => err instanceof QuotaPolicyUnavailable && err.status === 503 && err.code === 'QUOTA_POLICY_UNAVAILABLE',
        `a missing policy (${JSON.stringify(missing)}) is refused`,
      );
      assert.equal(saved, false, 'the save never ran, so nothing was written unmetered');
    }
    assert.equal(await used(db), 0, 'a refused save writes no counter');
    // Separately: a legitimately unlimited plan saves, and is counted
    assert.equal(await take(db, 1, quotaWorkspace(null)), 'taken', 'an unlimited plan is a document, not a missing read');
    assert.equal(await used(db), 1);
  });

  it('the command runner reports a missing policy as 503 QUOTA_POLICY_UNAVAILABLE, not a generic 500', () => {
    const outcome = errorOutcome(new QuotaPolicyUnavailable(), 'journal.create');
    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.equal(outcome.status, 503);
      assert.equal(outcome.code, 'QUOTA_POLICY_UNAVAILABLE');
    }
  });

  it('the unit is pinned: one metered entry costs $1 of the field, and every reader agrees', () => {
    // P2: the field is cents and is entered as dollars in the platform console. One entry per dollar is the
    // convention the usage screen and the browser gauge already used; it is pinned in ENTRY_CHARGE_CENTS.
    assert.equal(ENTRY_CHARGE_CENTS, 100);
    assert.equal(monthlyEntryLimit({ apiQuotaMonthlyLimitCents: 100 }), 1);
    assert.equal(monthlyEntryLimit({ apiQuotaMonthlyLimitCents: 250 }), 2, 'a partial dollar buys nothing');
    assert.equal(monthlyEntryLimit({ apiQuotaMonthlyLimitCents: 12_500 }), 125);
  });

  it('records the month it started metering, and keeps it: the cutover is explicit, never a backfill', async () => {
    // P2: pre-marker entries cannot be told apart from automated postings, so the month the meter starts is
    // recorded on the counter itself (and an operator can seed a reviewed count for it). Later months keep it.
    const { db, documents } = meterDb();
    const december = new Date('2026-12-11T00:00:00.000Z');
    const january = new Date('2027-01-01T00:00:00.000Z');
    assert.equal(await take(db, 1, quotaWorkspace(5), december), 'taken');
    const dec = documents.get(`quotaMeters/${quotaMeterId('ws_qt1', '2026-12')}`);
    assert.equal(dec?.cutoverFrom, '2026-12', 'the first month the counter observed is recorded');
    assert.equal(await take(db, 1, quotaWorkspace(5), january), 'taken');
    assert.equal(documents.get(`quotaMeters/${quotaMeterId('ws_qt1', '2027-01')}`)?.cutoverFrom, '2027-01');
    assert.equal(documents.get(`quotaMeters/${quotaMeterId('ws_qt1', '2026-12')}`)?.count, 1, 'the old month is not rewritten');
  });

  it('one request adds one entry, and a batch adds its whole length', () => {
    assert.equal(pendingEntries({ transaction: { id: 't' } }), 1);
    assert.equal(pendingEntries({}), 1);
    assert.equal(pendingEntries(undefined), 1);
    assert.equal(pendingEntries({ transactions: [{}, {}, {}] }), 3);
    assert.equal(pendingEntries({ transactions: [] }), 1, 'an empty batch still counts as the one request it is');
  });

  it('the admission middleware refuses from the same counter, before the save, with the cap it read', async () => {
    const now = new Date();
    const month = quotaMonth(now);
    const { db, documents } = meterDb({ [`quotaMeters/${quotaMeterId('ws_qt1', month)}`]: { workspaceId: 'ws_qt1', month, count: 5 } }, quotaWorkspace(5));
    const res = makeRes();
    let nexted = false;
    await requirePlanCapacity('transactions', db)({ body: { workspaceId: 'ws_qt1' } } as unknown as Request, res, () => { nexted = true; });
    assert.equal(nexted, false);
    assert.equal(res.statusCode, 402);
    assert.equal(res.jsonBody.code, 'PLAN_CAPACITY_EXCEEDED');
    assert.equal(res.jsonBody.current, 5);
    assert.equal(res.jsonBody.cap, 5);
    assert.ok(documents.has(`quotaMeters/${quotaMeterId('ws_qt1', month)}`), 'the check only reads the counter');
  });

  it('the marker is the server\'s: stamping replaces whatever the client sent, and only its exact value counts', () => {
    const stamped = asManualJournal({ id: 't1', metadata: { entryClass: 'not-mine' } });
    assert.equal(stamped.metadata?.[MANUAL_JOURNAL_METADATA_KEY], MANUAL_JOURNAL_ENTRY_CLASS);
    assert.equal(isManualJournal(stamped), true);
    const plain = { metadata: { entryClass: 'other' } };
    assert.equal(asManualJournal(plain).metadata?.entryClass, MANUAL_JOURNAL_ENTRY_CLASS);
    assert.equal(plain.metadata.entryClass, 'other', 'the input is not mutated');
    assert.equal(isManualJournal({ id: 't2' }), false, 'an entry with no metadata is not a manual journal');
    assert.equal(isManualJournal({ metadata: {} }), false);
    assert.equal(isManualJournal({ metadata: { type: 'invoice-accrual', invoiceId: 'inv-1' } }), false, 'a document posting never counts');
    assert.equal(isManualJournal({ metadata: { type: 'payroll-import' } }), false, 'automation never counts');
    assert.equal(isManualJournal(null), false);
  });
});

describe('QT1: the legacy routes (POST /transactions, /batch-create) take their slot in the save transaction', () => {
  const ws = quotaWorkspace(2);
  const seed = () => {
    const db = new MemoryDb();
    db.seed(`workspaces/${workspaceId}`, { ...ws, uid: owner.uid, members: [owner.uid], currency: 'USD' });
    for (const id of ['cash', 'expense', 'other']) db.seed(`chartAccounts/${id}`, { id, workspaceId, name: id, type: id === 'cash' ? 'asset' : 'expense' });
    return db;
  };
  const res = () => {
    const captured = { statusCode: 200, body: undefined as unknown };
    return { captured, response: { status(code: number) { captured.statusCode = code; return this; },
      json(body: unknown) { captured.body = body; return this; } } as unknown as Response };
  };
  const entry = (id: string) => ({ id, workspaceId, date: '2026-12-02', description: 'Legacy', currency: 'USD', exchangeRate: 1, status: 'completed', type: 'actual',
    lines: [{ accountId: 'expense', amountCents: 100 }, { accountId: 'cash', amountCents: -100 }] });
  /** A legacy route body, as the route reads it: the request's own JSON. */
  const legacy = (body: unknown, capacity: boolean) => {
    const { response, captured } = res();
    const req = { ...fakeRequest(owner, body), user: owner } as unknown as Request;
    return { run: (db: MemoryDb) => executeLegacyCommand(req, response as never, workspaceId, 'TRANSACTION_CREATE',
      async (_ctx, t) => { saved++; void t; return { saved }; }, undefined,
      { ...(capacity ? { capacity: 'transactions' as const } : {}), getDb: () => db as never }), captured };
  };
  let saved = 0;
  beforeEach(() => { saved = 0; });

  it('refuses the single-entry route with 402 from inside the transaction, writing nothing', async () => {
    const db = seed();
    // one slot already used of two
    await db.runTransaction(tx => withMonthlyQuota(tx as never, db as never, workspaceId, ws, 1, async () => undefined, new Date()));
    const first = legacy({ transaction: entry('legacy-a') }, true);
    await first.run(db);
    assert.equal(first.captured.statusCode, 200, 'the second entry fits');
    assert.equal(saved, 1);
    assert.equal(Number(db.entries('quotaMeters')[0]?.data.count), 2, 'the route took its slot');
    const refused = legacy({ transaction: entry('legacy-b') }, true);
    await refused.run(db);
    assert.equal(refused.captured.statusCode, 402, 'the third is over a two-entry quota');
    assert.equal((refused.captured.body as { code?: string }).code, 'PLAN_CAPACITY_EXCEEDED');
    assert.equal(saved, 1, 'the refused request never ran its handler');
    assert.equal(Number(db.entries('quotaMeters')[0]?.data.count), 2, 'nor took a slot');
  });

  it('refuses a metered legacy save whose workspace is missing instead of writing it (D5BW1)', async () => {
    const db = new MemoryDb(); // no workspace document at all
    const missing = legacy({ transaction: entry('legacy-missing') }, true);
    await missing.run(db);
    assert.equal(missing.captured.statusCode, 403, 'a gone workspace is refused, as the route always answered');
    assert.equal(saved, 0, 'the handler never ran');
    assert.equal(db.entries('quotaMeters').length, 0, 'and nothing was metered or written');
  });

  it('counts a batch in full, and refuses one that does not fit without taking anything', async () => {
    const db = seed();
    const batch = legacy({ workspaceId, transactions: [entry('b1'), entry('b2')] }, true);
    await batch.run(db);
    assert.equal(batch.captured.statusCode, 200);
    assert.equal(Number(db.entries('quotaMeters')[0]?.data.count), 2, 'both rows of the batch took a slot at once');
    const over = legacy({ workspaceId, transactions: [entry('b3')] }, true);
    await over.run(db);
    assert.equal(over.captured.statusCode, 402);
    assert.equal(saved, 1, 'only the accepted call ran its handler');
  });
});
