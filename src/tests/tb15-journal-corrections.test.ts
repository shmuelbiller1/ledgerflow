/**
 * TB-15 (#2086) — actions that failed when they should have worked:
 *
 *   1. `journal.edit` asked for a `workspaceId` its own schema has no field for, so a plain replacement of an entry
 *      was refused with "Invalid payload: missing workspaceId";
 *   2. a journal's lines could not be corrected at all: `partialUpdate` answered "Restricted fields cannot be modified
 *      via partialUpdate" for every entry, draft or posted.
 *
 * Both are fixed here: the entry's books are the command's, and lines are corrected through the same door and the same
 * checks a full edit meets (a posted entry still says to reverse and repost, which is the accounting, not a bug).
 *
 * The rest of the item: `watches.create` and `project.create` answer properly once given the fields they document (the
 * tests below hold them working), and `journal.bulk` with entries needs a PostgreSQL database to run — its test is
 * here and skips without `LF_TEST_DATABASE_URL`, as the other database tests do.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { AnyCommandDefinition } from '../server/commands/types';
import { journalEditCommand } from '../server/commands/journalEdit';
import { ledgerBulkCommand } from '../server/commands/ledgerBulk';
import { watchCreateCommand } from '../server/commands/watches';
import { projectCreateCommand } from '../server/commands/projects';
import { commandHarness, MemoryDb } from './helpers/commandTestUtils';
import { TEST_CURRENCY } from './helpers/testCurrency';

const OWNER = 'owner-1';
const WS = 'ws-tb15';
const id = (name: string) => `${WS}_${name}`;
const COMMANDS: AnyCommandDefinition[] = [journalEditCommand, ledgerBulkCommand, watchCreateCommand, projectCreateCommand];

const lines = (amount: number) => [
  { accountId: id('bank'), amountCents: amount },
  { accountId: id('rent'), amountCents: -amount },
];

function seed(db: MemoryDb): void {
  db.seed(`workspaces/${WS}`, { uid: OWNER, name: 'Ledger Lane Co', currency: TEST_CURRENCY, members: [OWNER], roles: { [OWNER]: 'owner' } });
  for (const account of [
    { id: id('bank'), name: 'Harbor Bank', type: 'asset', category: 'Cash', code: '1010' },
    { id: id('sales'), name: 'Service Revenue', type: 'income', category: 'Revenue', code: '4000' },
    { id: id('rent'), name: 'Rent', type: 'expense', category: 'Expenses', code: '5000' },
  ]) db.seed(`chartAccounts/${account.id}`, { workspaceId: WS, uid: OWNER, balanceCents: 0, ...account });
  db.seed(`transactions/${id('draft')}`, {
    workspaceId: WS, uid: OWNER, date: '2026-03-10', description: 'Draft journal', status: 'draft', type: 'journal',
    currency: TEST_CURRENCY, totalAmountCents: 100, lines: [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }],
  });
  db.seed(`transactions/${id('posted')}`, {
    workspaceId: WS, uid: OWNER, date: '2026-03-10', description: 'Posted journal', status: 'completed', type: 'journal',
    currency: TEST_CURRENCY, totalAmountCents: 100, lines: [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('sales'), amountCents: -100 }],
  });
  db.seed(`invoices/${id('inv')}`, { workspaceId: WS, uid: OWNER, customerId: id('c1'), number: 'INV-9', amountCents: 5000, status: 'sent', date: '2026-03-01' });
}

const harness = () => commandHarness({ commands: COMMANDS, workspaceId: WS, seed });

describe('TB-15 a journal is corrected', () => {
  test('a full replacement no longer asks for the workspace it already knows', async () => {
    const h = await harness();
    const answer = await h.run(OWNER, 'journal.edit', {
      id: id('draft'),
      transaction: { date: '2026-03-11', description: 'Corrected', status: 'draft', type: 'journal', currency: TEST_CURRENCY, lines: lines(300) },
    });
    assert.equal(answer.status, 200, JSON.stringify(await answer.clone().json()));
    const stored = h.db.read(`transactions/${id('draft')}`) as Record<string, unknown>;
    assert.equal(stored.description, 'Corrected');
    assert.equal((stored.lines as Array<{ accountId: string }>)[1].accountId, id('rent'));
    assert.equal(Number(stored.totalAmountCents), 300);
  });

  test('naming another set of books is still refused', async () => {
    const h = await harness();
    const answer = await h.run(OWNER, 'journal.edit', {
      id: id('draft'),
      transaction: { workspaceId: 'someone-else', date: '2026-03-11', lines: lines(100), status: 'draft', type: 'journal' },
    });
    assert.equal(answer.status, 403);
  });

  test('a correction that would leave the entry with nothing is refused, in the words journal.create uses', async () => {
    const h = await harness();
    const answer = await h.run(OWNER, 'journal.edit', {
      id: id('draft'), partialUpdate: { lines: [{ accountId: id('bank'), amountCents: 0 }, { accountId: id('rent'), amountCents: 0 }] },
    });
    assert.equal(answer.status, 400, JSON.stringify(await answer.clone().json()));
    const body = await answer.json() as { message?: string };
    assert.match(String(body.message), /Every line of this entry is zero/);
    // nothing was written: the entry still carries the lines it had
    const stored = h.db.read(`transactions/${id('draft')}`) as { lines: Array<{ amountCents: number }> };
    assert.notEqual(stored.lines[0].amountCents, 0);
  });

  test('a whole metadata object and a dotted key sent together both survive the correction', async () => {
    const h = await commandHarness({
      commands: COMMANDS, workspaceId: WS,
      seed: (db: MemoryDb) => {
        seed(db);
        db.seed(`transactions/${id('noted')}`, {
          workspaceId: WS, uid: OWNER, date: '2026-03-10', description: 'Noted draft', status: 'draft', type: 'journal',
          currency: TEST_CURRENCY, totalAmountCents: 100, metadata: { note: 'old', keepMe: 'yes' },
          lines: lines(100),
        });
      },
    });
    // a correction of the lines, beside which the same person sends a whole metadata object and one more key of it
    const answer = await h.run(OWNER, 'journal.edit', {
      id: id('noted'), partialUpdate: { lines: lines(250), metadata: { note: 'new' }, 'metadata.tag': 'checked' },
    });
    assert.equal(answer.status, 200, JSON.stringify(await answer.clone().json()));
    const stored = h.db.read(`transactions/${id('noted')}`) as { metadata?: Record<string, unknown> };
    // the object the person sent is the base, the dotted key is laid over it: the old note is not put back
    assert.equal(stored.metadata?.note, 'new');
    assert.ok(JSON.stringify(stored.metadata ?? {}).includes('checked'), JSON.stringify(stored.metadata));
  });

  test('a correction that credits what customers owe is accepted when the customer comes with it as a dotted key', async () => {
    const h = await commandHarness({
      commands: COMMANDS, workspaceId: WS,
      seed: (db: MemoryDb) => {
        seed(db);
        db.seed(`chartAccounts/${id('ar2')}`, {
          workspaceId: WS, uid: OWNER, balanceCents: 0, id: id('ar2'), name: 'Accounts Receivable',
          type: 'asset', category: 'Receivables', code: '1100',
        });
        db.seed(`customers/${id('c1')}`, { id: id('c1'), workspaceId: WS, uid: OWNER, name: 'Bright Side Co', status: 'active' });
      },
    });
    const owed = [
      { accountId: id('ar2'), amountCents: -100 },
      { accountId: id('bank'), amountCents: 100 },
    ];
    // nobody named: the same refusal journal.create gives
    const partyless = await h.run(OWNER, 'journal.edit', { id: id('draft'), partialUpdate: { lines: owed } });
    assert.equal(partyless.status, 400, JSON.stringify(await partyless.clone().json()));
    assert.match(String((await partyless.json() as { message?: string }).message), /name the customer it belongs to/);
    // the customer sent beside the lines as a dotted key is part of the correction, not something written after it
    const named = await h.run(OWNER, 'journal.edit', {
      id: id('draft'), partialUpdate: { lines: owed, 'metadata.customerId': id('c1') },
    });
    assert.equal(named.status, 200, JSON.stringify(await named.clone().json()));
  });

  test("a draft's lines are corrected, and the total follows them", async () => {
    const h = await harness();
    const answer = await h.run(OWNER, 'journal.edit', { id: id('draft'), partialUpdate: { lines: lines(250) } });
    assert.equal(answer.status, 200, JSON.stringify(await answer.clone().json()));
    const stored = h.db.read(`transactions/${id('draft')}`) as Record<string, unknown>;
    const kept = (stored.lines as Array<{ accountId: string; amountCents: number }>).map(line => ({ accountId: line.accountId, amountCents: line.amountCents }));
    assert.deepEqual(kept, lines(250));
    assert.equal(Number(stored.totalAmountCents), 250);
  });

  test('lines on an account outside the chart are refused, as a full edit refuses them', async () => {
    const h = await harness();
    const answer = await h.run(OWNER, 'journal.edit', {
      id: id('draft'),
      partialUpdate: { lines: [{ accountId: 'no-such-account', amountCents: 100 }, { accountId: id('rent'), amountCents: -100 }] },
    });
    assert.equal(answer.status, 400);
    const body = await answer.json() as { message?: string };
    assert.match(String(body.message), /does not exist|not belong/i);
  });

  test('a posted entry says to reverse and repost rather than bending its lines', async () => {
    const h = await harness();
    const answer = await h.run(OWNER, 'journal.edit', { id: id('posted'), partialUpdate: { lines: lines(250) } });
    assert.equal(answer.status, 409);
    const body = await answer.json() as { message?: string };
    assert.match(String(body.message), /reversing entry and a corrected one/);
    const stored = h.db.read(`transactions/${id('posted')}`) as Record<string, unknown>;
    assert.equal(Number(stored.totalAmountCents), 100, 'nothing was written');
  });

  test('a note beside corrected lines is written with them', async () => {
    const h = await harness();
    const answer = await h.run(OWNER, 'journal.edit', {
      id: id('draft'), partialUpdate: { lines: lines(400), description: 'Corrected with a note' },
    });
    assert.equal(answer.status, 200, JSON.stringify(await answer.clone().json()));
    const stored = h.db.read(`transactions/${id('draft')}`) as Record<string, unknown>;
    assert.equal(stored.description, 'Corrected with a note');
    const kept = (stored.lines as Array<{ accountId: string; amountCents: number }>).map(line => ({ accountId: line.accountId, amountCents: line.amountCents }));
    assert.deepEqual(kept, lines(400));
  });

  test('a note of the entry, and a key of its metadata, are written beside the lines too', async () => {
    const h = await harness();
    const answer = await h.run(OWNER, 'journal.edit', {
      id: id('draft'),
      partialUpdate: { lines: lines(500), notes: 'checked by the owner', 'metadata.note': 'from the partial update' },
    });
    assert.equal(answer.status, 200, JSON.stringify(await answer.clone().json()));
    const stored = h.db.read(`transactions/${id('draft')}`) as Record<string, unknown>;
    assert.equal(stored.notes, 'checked by the owner', 'the note the request sent is not dropped');
    assert.equal((stored.metadata as Record<string, unknown>)?.note, 'from the partial update');
    const kept = (stored.lines as Array<{ accountId: string; amountCents: number }>).map(line => ({ accountId: line.accountId, amountCents: line.amountCents }));
    assert.deepEqual(kept, lines(500));
    assert.equal(Number(stored.totalAmountCents), 500);
  });

  test('a key of the metadata already stored is kept when a correction names another one', async () => {
    const h = await harness();
    // the entry as it is stored: the metadata is one object (the memory harness writes dotted keys literally, so it is
    // seeded rather than sent through a partial update)
    const stored_ = h.db.read(`transactions/${id('draft')}`) as Record<string, unknown>;
    h.db.seed(`transactions/${id('draft')}`, { ...stored_, metadata: { note: 'first' } });
    const answer = await h.run(OWNER, 'journal.edit', { id: id('draft'), partialUpdate: { lines: lines(600), 'metadata.tag': 'second' } });
    assert.equal(answer.status, 200, JSON.stringify(await answer.clone().json()));
    const metadata = (h.db.read(`transactions/${id('draft')}`) as Record<string, unknown>).metadata as Record<string, unknown>;
    assert.deepEqual({ note: metadata?.note, tag: metadata?.tag }, { note: 'first', tag: 'second' });
  });
});

describe('TB-15 a correction cannot slip a label into a closed company', () => {
  // the review's P1: a label sent beside corrected lines was applied after the closed-month check, so the check read
  // the old company while the write carried the new one
  const locked = () => commandHarness({
    commands: COMMANDS, workspaceId: WS,
    seed: (db: MemoryDb) => {
      seed(db);
      db.seed(`workspaces/${WS}`, {
        uid: OWNER, name: 'Ledger Lane Co', currency: TEST_CURRENCY, members: [OWNER], roles: { [OWNER]: 'owner' },
        dimensions: [{ id: 'world', name: 'Company', isWorld: true }],
        worldPeriodLocks: { [id('acme')]: { lockDate: '2026-03-31' } },
      });
      db.seed(`chartAccounts/${id('acme')}`, { workspaceId: WS, uid: OWNER, name: 'Acme', type: 'asset', code: '9999', isDimensionNode: true });
      db.seed(`chartAccounts/${id('beta')}`, { workspaceId: WS, uid: OWNER, name: 'Beta', type: 'asset', code: '9998', isDimensionNode: true });
    },
  });

  test('a label on its own is refused, as it always was', async () => {
    const h = await locked();
    const answer = await h.run(OWNER, 'journal.edit', { id: id('draft'), partialUpdate: { 'dimensions.world': id('acme') } });
    assert.equal(answer.status, 409);
  });

  test('a label sent beside corrected lines is refused the same way, and nothing is written', async () => {
    const h = await locked();
    const answer = await h.run(OWNER, 'journal.edit', {
      id: id('draft'), partialUpdate: { lines: lines(250), 'dimensions.world': id('acme') },
    });
    assert.equal(answer.status, 409, JSON.stringify(await answer.clone().json()));
    const stored = h.db.read(`transactions/${id('draft')}`) as Record<string, unknown>;
    assert.equal((stored.dimensions as Record<string, unknown> | undefined)?.world, undefined, 'the closed company is not written');
    assert.equal(Number(stored.totalAmountCents), 100, 'the lines are not written either');
  });

  test('a company whose month is open takes the same correction', async () => {
    const h = await locked();
    const answer = await h.run(OWNER, 'journal.edit', {
      id: id('draft'), partialUpdate: { lines: lines(250), 'dimensions.world': id('beta') },
    });
    assert.equal(answer.status, 200, JSON.stringify(await answer.clone().json()));
    const stored = h.db.read(`transactions/${id('draft')}`) as Record<string, unknown>;
    assert.equal((stored.dimensions as Record<string, unknown> | undefined)?.world, id('beta'));
    assert.equal(Number(stored.totalAmountCents), 250);
  });
});

describe('TB-15 a correction cannot post an entry without its required label', () => {
  // the review's second P1: a dotted label sent beside corrected lines was applied after the label check, so nulling
  // a required label looked like the entry still had it
  const labelled = () => commandHarness({
    commands: COMMANDS, workspaceId: WS,
    seed: (db: MemoryDb) => {
      seed(db);
      db.seed(`workspaces/${WS}`, {
        uid: OWNER, name: 'Ledger Lane Co', currency: TEST_CURRENCY, members: [OWNER], roles: { [OWNER]: 'owner' },
        dimensions: [{ id: 'project', name: 'Project', requiredOn: { accountIds: [id('rent')], since: '2026-01-01', refuse: true } }],
      });
      db.seed(`transactions/${id('pending')}`, {
        workspaceId: WS, uid: OWNER, date: '2026-03-10', description: 'Pending', status: 'pending', type: 'journal',
        currency: TEST_CURRENCY, totalAmountCents: 100, dimensions: { project: 'A' },
        lines: [{ accountId: id('bank'), amountCents: 100 }, { accountId: id('rent'), amountCents: -100 }],
      });
    },
  });

  test('a required label taken off a posted entry is refused', async () => {
    const h = await labelled();
    // the label alone, sent as null: "this entry has no project", which the rule does not allow
    const answer = await h.run(OWNER, 'journal.edit', { id: id('pending'), partialUpdate: { 'dimensions.project': null } });
    assert.equal(answer.status, 400, JSON.stringify(await answer.clone().json()));
    const body = await answer.json() as { message?: string };
    assert.match(String(body.message), /needs Project .*required label/);
    const stored = h.db.read(`transactions/${id('pending')}`) as Record<string, unknown>;
    assert.equal((stored.dimensions as Record<string, unknown> | undefined)?.project, 'A', 'nothing was written');
  });

  test('the same correction with another label on the entry goes through', async () => {
    const h = await labelled();
    const answer = await h.run(OWNER, 'journal.edit', { id: id('pending'), partialUpdate: { 'dimensions.project': 'B' } });
    assert.equal(answer.status, 200, JSON.stringify(await answer.clone().json()));
    // the write itself is the database layer's (a dotted key is set nested by Firestore); here the point is that a
    // labelled correction is not refused
  });
});

describe('TB-15 the actions that answered with internal messages', () => {
  test('watches.create answers a record it cannot see with words, never with an internal message', async () => {
    const h = await harness();
    // the watch store reads the record's row from the database; without one it is "not in this workspace", plainly
    const missing = await h.run(OWNER, 'watches.create', { record: { type: 'invoice', id: id('nope'), label: 'INV-0' } });
    assert.equal(missing.status, 404);
    const body = await missing.json() as { message?: string; code?: string };
    assert.match(String(body.message), /not in this workspace/);
    assert.equal(body.code, 'NOT_FOUND');
    assert.doesNotMatch(String(body.message), /internal server error/i);
  });

  test('project.create makes the project, budget and all', async () => {
    const h = await harness();
    const made = await h.run(OWNER, 'project.create', { name: 'Harbor job', budgetLimitCents: 500_000 });
    assert.equal(made.status, 200, JSON.stringify(await made.clone().json()));
    const madeBody = await made.json() as { data?: { project?: { id: string; name: string } } };
    assert.equal(madeBody.data?.project?.name, 'Harbor job');
    const stored = h.db.read(`projects/${madeBody.data?.project?.id}`) as Record<string, unknown>;
    assert.equal(Number(stored.budgetCents), 500_000);
  });
});

describe('TB-15 journal.bulk against a real database', { skip: !(process.env.DATABASE_URL || process.env.LF_TEST_DATABASE_URL) && 'no test database: the bulk door writes through the PostgreSQL layer' }, () => {
  // These two commands read and write the database itself, not the memory harness the rest of the file uses: the rows
  // they work on are put there, and taken away, here.
  let pool: { query: (text: string, values?: unknown[]) => Promise<unknown>; end: () => Promise<void> } | undefined;
  const row = (table: string, id_: string, data: Record<string, unknown>) =>
    `insert into public."${table}" (id, data) values ('${id_}', '${JSON.stringify(data).replace(/'/g, "''")}') on conflict (id) do nothing`;
  before(async () => {
    const url = process.env.DATABASE_URL || process.env.LF_TEST_DATABASE_URL;
    if (!url) return;
    // the bulk door writes through the PostgreSQL layer, which reads DATABASE_URL: CI provides only the test URL
    if (!process.env.DATABASE_URL) process.env.DATABASE_URL = url;
    const pg = (await import('pg')).default;
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    pool = client as unknown as typeof pool;
    await client.query(row('workspaces', WS, { id: WS, uid: OWNER, name: 'Ledger Lane Co', currency: TEST_CURRENCY, members: [OWNER], roles: { [OWNER]: 'owner' } }));
    for (const account of [
      { id: id('bank'), name: 'Harbor Bank', type: 'asset', category: 'Cash', code: '1010' },
      { id: id('sales'), name: 'Service Revenue', type: 'income', category: 'Revenue', code: '4000' },
      { id: id('rent'), name: 'Rent', type: 'expense', category: 'Expenses', code: '5000' },
    ]) await client.query(row('chartAccounts', account.id, { workspaceId: WS, uid: OWNER, balanceCents: 0, ...account }));
  });

  after(async () => {
    if (!pool) return;
    for (const table of ['transactions', 'invoices', 'chartAccounts', 'workspaces', 'watches']) {
      await pool.query(`delete from public."${table}" where workspace_id = '${WS}' or id like '${WS}%' or id = '${WS}'`).catch(() => {});
    }
    await pool.end();
  });

  test('entries sent to journal.bulk are posted, not refused with an internal message', async () => {
    const h = await harness();
    const answer = await h.run(OWNER, 'journal.bulk', {
      transactions: [{
        workspaceId: WS, date: '2026-03-12', description: 'Bulk entry', status: 'draft', type: 'journal', currency: TEST_CURRENCY, lines: lines(120),
      }],
    });
    assert.equal(answer.status, 200, JSON.stringify(await answer.clone().json()));
  });
});
