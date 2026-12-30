/** The daily round (SETUP-FILES-ROUND part 3): owner schedule, one order, resume, failure isolation, stop and no credits. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test, { after, before, describe } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { runRoundForWorkspace, runDueDailyRounds } from '../areas/assistant/server/dailyRound';
import {
  DAILY_ROUND_DEFAULT_DAYS, booksTimezone, dailyRoundSchedule, dailyRoundState, mostRecentDailyRoundSlot, nextDailyRoundAt,
} from '../areas/assistant/domain/dailyRound';
import { DAILY_ROUND, ALL_STOPPED, RECORD_MATCHES } from '../lib/scheduledWork';
import { workspaceScheduledWorkCommand } from '../server/commands/scheduledWork';
import type { AnyCommandDefinition } from '../server/commands/types';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { fakeRequest, MemoryDb, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import { startAssistantFixture } from './helpers/assistantTurnHarness';
import { prepareWorkspaceBills } from '../server/services/scheduledBillPreparation';

const runSwitch = (db: MemoryDb, input: unknown, user: { uid: string } = owner) => runRegisteredCommand(
  fakeRequest(user as typeof owner, input),
  { definition: workspaceScheduledWorkCommand as unknown as AnyCommandDefinition, workspaceId, input },
  runnerDependencies(db),
);
const workspace = (db: MemoryDb) => db.read(`workspaces/${workspaceId}`)!;

test('the round is off at the start; the owner chooses time and days in the time zone of the books', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { timezone: 'America/New_York' });
  assert.equal(dailyRoundSchedule(workspace(db)), null, 'off until an owner turns it on');
  const invalid = async (input: unknown) => { const outcome = await runSwitch(db, input); return outcome.ok ? 'ok' : outcome.code; };
  assert.equal(await invalid({ work: DAILY_ROUND, on: true }), 'INVALID_INPUT');
  assert.equal(await invalid({ work: DAILY_ROUND, on: true, time: '07:00' }), 'INVALID_INPUT');
  assert.equal(await invalid({ work: DAILY_ROUND, on: true, time: '25:00', days: [1] }), 'INVALID_INPUT');
  assert.equal(await invalid({ work: DAILY_ROUND, on: true, time: '07:00', days: [] }), 'INVALID_INPUT');
  assert.equal(await invalid({ work: 'bankMatching', on: true, time: '07:00', days: [1] }), 'INVALID_INPUT');

  assert.equal(await invalid({ work: DAILY_ROUND, on: true, time: '07:30', days: [1, 3, 5] }), 'ok');
  const saved = dailyRoundSchedule(workspace(db));
  assert.ok(saved);
  assert.deepEqual([saved.time, saved.days, saved.timezone, saved.byUid], ['07:30', [1, 3, 5], 'America/New_York', owner.uid]);
  assert.equal(await invalid({ work: DAILY_ROUND, on: false }), 'ok');
  assert.equal(dailyRoundSchedule(workspace(db)), null);
  assert.equal(booksTimezone({}), 'UTC');
});

test('the chosen wall-clock time follows the books time zone, days and daylight saving', () => {
  const winter = mostRecentDailyRoundSlot(new Date('2026-12-28T12:30:00Z'), {
    time: '07:00', days: [1], timezone: 'America/New_York', at: '2026-12-28T00:00:00Z',
  });
  assert.equal(winter?.slot, '2026-12-28');
  assert.equal(winter?.dueAt.toISOString(), '2026-12-28T12:00:00.000Z');
  assert.equal(mostRecentDailyRoundSlot(new Date('2026-12-28T12:30:00Z'), {
    time: '07:00', days: [1], timezone: 'America/New_York', at: '2026-12-28T12:10:00Z',
  }), null, 'turning it on after the time waits for the next chosen day');

  const summer = mostRecentDailyRoundSlot(new Date('2026-07-01T11:30:00Z'), {
    time: '07:00', days: [3], timezone: 'America/New_York', at: '2026-06-01T00:00:00Z',
  });
  assert.equal(summer?.slot, '2026-07-01');
  assert.equal(summer?.dueAt.toISOString(), '2026-07-01T11:00:00.000Z');
  const next = nextDailyRoundAt(new Date('2026-07-01T11:30:00Z'), {
    time: '07:00', days: [3], timezone: 'America/New_York', at: '2026-06-01T00:00:00Z',
  });
  assert.equal(next?.slot, '2026-07-08');
  assert.deepEqual([...DAILY_ROUND_DEFAULT_DAYS], [1, 2, 3, 4, 5]);
});

test('nonexistent spring-forward times run at the next valid local instant and repeated fall-back times run once', () => {
  const spring = { time: '02:30', days: [0], timezone: 'America/New_York', at: '2027-03-10T00:00:00Z' };
  const springNext = nextDailyRoundAt(new Date('2027-03-14T00:00:00Z'), spring);
  assert.equal(springNext?.slot, '2027-03-14');
  assert.equal(springNext?.dueAt.toISOString(), '2027-03-14T07:00:00.000Z', '02:30 does not exist, so the round runs at 03:00 local');
  assert.equal(nextDailyRoundAt(new Date('2027-03-14T07:00:00Z'), spring)?.slot, '2027-03-21');
  const springRecent = mostRecentDailyRoundSlot(new Date('2027-03-14T07:30:00Z'), spring);
  assert.equal(springRecent?.slot, '2027-03-14');
  assert.equal(springRecent?.dueAt.toISOString(), '2027-03-14T07:00:00.000Z');
  assert.equal(mostRecentDailyRoundSlot(new Date('2027-03-14T06:59:59Z'), spring), null, 'never before the selected time');

  const fall = { time: '01:30', days: [0], timezone: 'America/New_York', at: '2027-10-01T00:00:00Z' };
  const fallNext = nextDailyRoundAt(new Date('2027-11-07T00:00:00Z'), fall);
  assert.equal(fallNext?.slot, '2027-11-07');
  assert.equal(fallNext?.dueAt.toISOString(), '2027-11-07T05:30:00.000Z', 'the first 01:30, before the clocks repeat');
  assert.equal(nextDailyRoundAt(new Date('2027-11-07T05:30:00Z'), fall)?.slot, '2027-11-14');
  const fallRecent = mostRecentDailyRoundSlot(new Date('2027-11-07T06:45:00Z'), fall);
  assert.equal(fallRecent?.slot, '2027-11-07');
  assert.equal(fallRecent?.dueAt.toISOString(), '2027-11-07T05:30:00.000Z');
});

test('a connected-AI round works with no AI provider and moves no credits or allowance', async () => {
  const savedKeys = { gemini: process.env.GEMINI_API_KEY, google: process.env.GOOGLE_API_KEY, openai: process.env.OPENAI_API_KEY };
  delete process.env.GEMINI_API_KEY; delete process.env.GOOGLE_API_KEY; delete process.env.OPENAI_API_KEY;
  try {
    const db = new MemoryDb();
    seedWorkspace(db, workspaceId, { timezone: 'UTC', lockedUntilDate: '9999-12-31', currency: 'USD' });
    const before = {
      credits: db.entries('aiCreditBalances').length, ledger: db.entries('billingLedger').length,
      notices: db.entries('notifications').length,
    };
    const outcome = await runRoundForWorkspace(db as never, workspaceId, {
      trigger: 'connected-ai', actorUid: owner.uid, now: new Date('2026-12-29T09:00:00Z'),
    });
    assert.equal(outcome.status, 'completed');
    if (outcome.status !== 'completed') return;
    assert.equal(outcome.summary.message, '', 'nothing to say means no message');
    assert.equal(outcome.summary.since, '', 'the first round looks at what is new and waiting');
    assert.deepEqual(Object.keys(outcome.summary.steps).sort(), ['fetch', 'match', 'monthEnd', 'prepare', 'readFiles', 'record']);
    assert.equal(db.entries('notifications').length, before.notices, 'no notice when there is nothing to say');
    assert.equal(db.entries('aiCreditBalances').length, before.credits);
    assert.equal(db.entries('billingLedger').length, before.ledger);
    assert.equal(db.entries('agentRuns').length, 0, 'no model run and no AI reservation');
  } finally {
    if (savedKeys.gemini !== undefined) process.env.GEMINI_API_KEY = savedKeys.gemini; else delete process.env.GEMINI_API_KEY;
    if (savedKeys.google !== undefined) process.env.GOOGLE_API_KEY = savedKeys.google; else delete process.env.GOOGLE_API_KEY;
    if (savedKeys.openai !== undefined) process.env.OPENAI_API_KEY = savedKeys.openai; else delete process.env.OPENAI_API_KEY;
  }
});

test('a stopped round resumes where it stopped and never repeats a finished step', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, {
    timezone: 'UTC', lockedUntilDate: '9999-12-31', currency: 'USD',
    scheduledWorkflows: {
      dailyRoundState: {
        current: {
          roundId: 'connected-ai:2026-12-29:resume', slot: '2026-12-29', trigger: 'connected-ai',
          startedAt: '2026-12-29T08:00:00.000Z', since: '2026-12-28T09:00:00.000Z', actorUid: owner.uid,
          pausedAt: '2026-12-29T08:01:00.000Z',
          steps: { fetch: { at: '2026-12-29T08:00:10.000Z', ok: true, data: { sources: 2, fetched: 2, failures: [] } } },
        },
      },
    },
  });
  const outcome = await runRoundForWorkspace(db as never, workspaceId, {
    trigger: 'connected-ai', actorUid: owner.uid, now: new Date('2026-12-29T09:00:00Z'),
  });
  assert.equal(outcome.status, 'completed');
  if (outcome.status !== 'completed') return;
  assert.equal(outcome.summary.roundId, 'connected-ai:2026-12-29:resume');
  assert.equal(outcome.summary.steps.fetch?.at, '2026-12-29T08:00:10.000Z', 'the finished fetch step was kept, not run again');
  assert.match(outcome.summary.message, /Fetched 2 of 2 connected sources/);
  const state = dailyRoundState(workspace(db));
  assert.equal(state.current, undefined);
  assert.equal(state.last?.roundId, 'connected-ai:2026-12-29:resume');
});

test('a resumed paused round clears its paused marker before running a step', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, {
    timezone: 'UTC', lockedUntilDate: '9999-12-31', currency: 'USD',
    scheduledWorkflows: {
      dailyRoundState: {
        current: {
          roundId: 'connected-ai:2026-12-29:resume-lease', slot: '2026-12-29', trigger: 'connected-ai',
          startedAt: '2026-12-29T08:00:00.000Z', since: '2026-12-28T09:00:00.000Z', actorUid: owner.uid,
          pausedAt: '2026-12-29T08:01:00.000Z',
          steps: { fetch: { at: '2026-12-29T08:00:10.000Z', ok: true, data: { sources: 0, fetched: 0, failures: [] } } },
        },
      },
    },
  });
  let entered!: () => void;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const original = db.readRows.bind(db);
  let pausedOnce = false;
  db.readRows = async (sql: string, params: unknown[]) => {
    if (!pausedOnce && sql.includes('from "documents"')) { pausedOnce = true; entered(); await held; }
    return original(sql, params);
  };
  const running = runRoundForWorkspace(db as never, workspaceId, {
    trigger: 'connected-ai', actorUid: owner.uid, now: new Date('2026-12-29T09:00:00Z'),
  });
  await waiting;
  const during = dailyRoundState(workspace(db)).current;
  assert.equal(during?.pausedAt, undefined, 'the reclaimed round no longer carries pausedAt');
  assert.ok(during?.leaseUntil, 'the reclaimed round has a fresh lease');
  const second = await runRoundForWorkspace(db as never, workspaceId, {
    trigger: 'connected-ai', actorUid: owner.uid, now: new Date('2026-12-29T09:00:01Z'),
  });
  assert.equal(second.status, 'skipped');
  if (second.status === 'skipped') assert.equal(second.reason, 'busy', 'the fresh lease keeps a second caller out');
  release();
  assert.equal((await running).status, 'completed');
});

test('one failing connected source is named and does not stop the rest of the round', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { timezone: 'UTC', lockedUntilDate: '9999-12-31', currency: 'USD' });
  db.seed('integrationConnections/conn_bad', {
    id: 'conn_bad', workspaceId, provider: 'plaid', status: 'connected', createdAt: '2026-12-01T00:00:00.000Z',
  });
  db.tables = async () => new Set(['integrationConnections']);
  const outcome = await runRoundForWorkspace(db as never, workspaceId, {
    trigger: 'connected-ai', actorUid: owner.uid, now: new Date('2026-12-29T09:00:00Z'),
  });
  assert.equal(outcome.status, 'completed');
  if (outcome.status !== 'completed') return;
  assert.equal(outcome.summary.failures.some(line => /plaid:/.test(line)), true);
  assert.match(outcome.summary.message, /Not done:.*plaid:/);
  assert.ok(outcome.summary.steps.monthEnd, 'the later steps still ran');
  assert.ok(outcome.summary.steps.prepare);
});

test('Stop everything stops the round before any work', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, {
    timezone: 'UTC', currency: 'USD',
    scheduledWorkflows: { [ALL_STOPPED]: { enabled: true, byUid: owner.uid, at: '2026-12-28T00:00:00Z' } },
  });
  const outcome = await runRoundForWorkspace(db as never, workspaceId, {
    trigger: 'connected-ai', actorUid: owner.uid, now: new Date('2026-12-29T09:00:00Z'),
  });
  assert.equal(outcome.status, 'skipped');
  if (outcome.status === 'skipped') assert.equal(outcome.reason, 'stopped');
  assert.equal(dailyRoundState(workspace(db)).current, undefined);
  assert.equal(db.entries('notifications').length, 0);
});

test('the scheduled timer runs each owner slot once, ends with one notice, and keeps the bank limit switch', async () => {
  const now = new Date('2026-12-29T09:30:00Z');
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, {
    timezone: 'UTC', currency: 'USD', lockedUntilDate: '9999-12-31',
    scheduledWorkflows: {
      dailyRound: { enabled: true, byUid: owner.uid, at: '2026-12-28T00:00:00Z', time: '09:00', days: [2], timezone: 'UTC' },
      [RECORD_MATCHES]: { enabled: true, byUid: owner.uid, at: '2026-12-28T00:00:00Z', askAboveCents: 10000, currency: 'USD' },
    },
  });
  const first = await runDueDailyRounds(db as never, { now });
  assert.equal(first.ran, 1);
  const second = await runDueDailyRounds(db as never, { now });
  assert.equal(second.ran, 0, 'the same slot is not done twice');
  const state = dailyRoundState(workspace(db));
  assert.equal(state.current, undefined);
  assert.equal(state.last?.roundId, 'schedule:2026-12-29');
  assert.equal(state.last?.trigger, 'schedule');
  assert.equal((state as { scheduledSlot?: string }).scheduledSlot, '2026-12-29');
});

test('a pending bank line with no open document and no approved rule appears as an unmatched preparation question', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { timezone: 'UTC', currency: 'USD', lockedUntilDate: '9999-12-31' });
  db.seed(`bankLines/${workspaceId}-unmatched`, {
    id: `${workspaceId}-unmatched`, workspaceId, date: '2026-12-28', description: 'CARD UNKNOWN SHOP',
    status: 'pending', amountCents: -1234, currency: 'USD', accountId: `${workspaceId}-cash`,
  });
  const outcome = await runRoundForWorkspace(db as never, workspaceId, {
    trigger: 'connected-ai', actorUid: owner.uid, now: new Date('2026-12-29T09:00:00Z'),
  });
  assert.equal(outcome.status, 'completed');
  if (outcome.status !== 'completed') return;
  assert.equal(outcome.summary.questions.some(question => question.id === `bank:${workspaceId}-unmatched`), true);
  assert.match(outcome.summary.questions.find(question => question.id === `bank:${workspaceId}-unmatched`)?.question ?? '', /CARD UNKNOWN SHOP/);
  assert.match(outcome.summary.message, /Checked 1 waiting bank line: 0 clear, 1 need an answer/);
});

test('an assistant round with a company scope sees only that company\'s bank lines', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, {
    timezone: 'UTC', currency: 'USD', lockedUntilDate: '9999-12-31',
    dimensions: [{ id: 'world', name: 'Company', isWorld: true }], assistantWorldScope: 'north',
  });
  for (const [name, world, cents] of [['north', 'north', -1000], ['south', 'south', -2000]] as const) {
    db.seed(`bankLines/${workspaceId}-${name}`, {
      id: `${workspaceId}-${name}`, workspaceId, date: '2026-12-28', description: `${name.toUpperCase()} CO PAYMENT`,
      status: 'pending', amountCents: cents, currency: 'USD', accountId: `${workspaceId}-cash`,
      suggestion: { dimensions: { world }, tags: [], ruleIds: [] },
    });
  }
  const outcome = await runRoundForWorkspace(db as never, workspaceId, {
    trigger: 'connected-ai', actorUid: owner.uid, now: new Date('2026-12-29T09:00:00Z'),
  });
  assert.equal(outcome.status, 'completed');
  if (outcome.status !== 'completed') return;
  const text = JSON.stringify(outcome.summary);
  assert.match(text, /NORTH CO PAYMENT/);
  assert.doesNotMatch(text, /SOUTH CO PAYMENT/);
  assert.equal(outcome.summary.steps.match?.data.waiting, 1);
  assert.equal(outcome.summary.steps.match?.data.ask, 1);
  assert.equal(outcome.summary.steps.fetch?.data.skipped, 'assistant_world_scope', 'workspace-wide steps are skipped for a company-limited assistant');
  assert.equal(outcome.summary.steps.readFiles?.data.skipped, 'assistant_world_scope');
  assert.equal(outcome.summary.steps.monthEnd?.data.skipped, 'assistant_world_scope');
});

test('a company-scoped assistant round does not resume a round built without that scope', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, {
    timezone: 'UTC', currency: 'USD', lockedUntilDate: '9999-12-31', assistantWorldScope: 'north',
    scheduledWorkflows: {
      dailyRoundState: {
        current: {
          roundId: 'connected-ai:2026-12-29:unscoped', slot: '2026-12-29', trigger: 'connected-ai',
          startedAt: '2026-12-29T08:00:00.000Z', since: '2026-12-28T09:00:00.000Z', actorUid: owner.uid,
          pausedAt: '2026-12-29T08:01:00.000Z',
          steps: { prepare: { at: '2026-12-29T08:00:10.000Z', ok: true, data: { questions: [{ id: 'bank:south', question: 'SOUTH CO SECRET', proposedAnswer: 'Ask.' }], prepared: 1, failures: [] } } },
        },
      },
    },
  });
  const outcome = await runRoundForWorkspace(db as never, workspaceId, {
    trigger: 'connected-ai', actorUid: owner.uid, now: new Date('2026-12-29T09:00:00Z'),
  });
  assert.equal(outcome.status, 'skipped');
  if (outcome.status === 'skipped') assert.equal(outcome.reason, 'busy');
  assert.doesNotMatch(JSON.stringify(outcome), /SOUTH CO SECRET/);
});

test('more than fifty eligible files stop at fifty, report more, and do not advance the round watermark', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, { timezone: 'UTC', currency: 'USD', lockedUntilDate: '9999-12-31' });
  const bytes = Buffer.from('%PDF-1.4\nfile\n%%EOF\n').toString('base64');
  for (let i = 0; i < 51; i++) {
    const id = `${workspaceId}-file-${String(i).padStart(3, '0')}`;
    db.seed(`documents/${id}`, {
      id, workspaceId, uid: owner.uid, name: `${id}.pdf`, fileUrl: `data:application/pdf;base64,${bytes}`, mimeType: 'application/pdf', sizeBytes: 9,
      tags: ['General'], source: 'vault', createdAt: '2026-12-29T08:00:00.000Z', updatedAt: '2026-12-29T08:00:00.000Z',
      metadata: { ocrText: `Vendor: Daily Co\nInvoice #${i}\nDate: 2026-12-21\nTotal: $12.00` },
    });
  }
  const pool = { query: async () => ({ rows: [], rowCount: 0 }) };
  Object.assign(db, { pool });
  const prepared = await prepareWorkspaceBills(db as never, {
    workspaceId, byUid: owner.uid, since: '2026-12-28T09:00:00.000Z', now: new Date('2026-12-29T09:00:00Z'),
  });
  delete (db as unknown as { pool?: unknown }).pool;
  assert.equal(prepared.files, 50);
  assert.equal(prepared.more, true, 'a 51st eligible file is left for the next round');

  const ws = workspace(db);
  db.seed(`workspaces/${workspaceId}`, {
    ...ws,
    scheduledWorkflows: {
      ...(ws.scheduledWorkflows as Record<string, unknown>),
      dailyRoundState: {
        lastCompletedAt: '2026-12-28T09:00:00.000Z',
        current: {
          roundId: 'connected-ai:2026-12-29:files', slot: '2026-12-29', trigger: 'connected-ai',
          startedAt: '2026-12-29T09:00:00.000Z', since: '2026-12-28T09:00:00.000Z', actorUid: owner.uid,
          steps: { readFiles: { at: '2026-12-29T09:00:01.000Z', ok: true, data: { files: 50, started: 1, prepared: 0, questions: [], more: true, failures: [] } } },
        },
      },
    },
  });
  const outcome = await runRoundForWorkspace(db as never, workspaceId, {
    trigger: 'connected-ai', actorUid: owner.uid, now: new Date('2026-12-29T09:00:00Z'),
  });
  assert.equal(outcome.status, 'completed');
  assert.equal(dailyRoundState(workspace(db)).lastCompletedAt, '2026-12-28T09:00:00.000Z', 'the watermark did not pass the unread file');
});

test('a file that lands after the read-files step is not skipped when the round resumes later', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, {
    timezone: 'UTC', currency: 'USD', lockedUntilDate: '9999-12-31',
    scheduledWorkflows: {
      dailyRoundState: {
        lastCompletedAt: '2026-12-28T09:00:00.000Z',
        current: {
          roundId: 'connected-ai:2026-12-29:resume-files', slot: '2026-12-29', trigger: 'connected-ai',
          startedAt: '2026-12-29T09:00:00.000Z', since: '2026-12-28T09:00:00.000Z', actorUid: owner.uid,
          pausedAt: '2026-12-29T09:00:02.000Z',
          steps: { readFiles: { at: '2026-12-29T09:00:01.000Z', ok: true, data: { files: 0, started: 0, prepared: 0, questions: [], more: false, cutoff: '2026-12-29T09:00:00.000Z', failures: [] } } },
        },
      },
    },
  });
  const bytes = Buffer.from('%PDF-1.4\nfile\n%%EOF\n').toString('base64');
  const lateId = `${workspaceId}-late-file`;
  const original = db.readRows.bind(db);
  const documentSince: string[] = [];
  db.readRows = (async (sql: string, params: unknown[]) => {
    const rows = await original(sql, params) as Array<{ id: string; data?: Record<string, unknown> }>;
    if (!sql.includes('from "documents"')) return rows;
    documentSince.push(String(params[1]));
    return rows.filter(({ data }) => {
      const createdAt = String(data?.createdAt ?? '');
      return createdAt >= String(params[1]) && createdAt > String(params[2]) && createdAt <= String(params[3]);
    });
  }) as typeof db.readRows;

  // The file arrives after the first worker read files, while the round is paused.
  db.seed(`documents/${lateId}`, {
    id: lateId, workspaceId, uid: owner.uid, name: `${lateId}.pdf`, fileUrl: `data:application/pdf;base64,${bytes}`, mimeType: 'application/pdf', sizeBytes: 9,
    tags: ['General'], source: 'vault', createdAt: '2026-12-29T10:00:00.000Z', updatedAt: '2026-12-29T10:00:00.000Z',
    metadata: { ocrText: 'Vendor: Late Co\nInvoice #1\nDate: 2026-12-21\nTotal: $12.00' },
  });
  const resumed = await runRoundForWorkspace(db as never, workspaceId, {
    trigger: 'connected-ai', actorUid: owner.uid, now: new Date('2026-12-29T11:00:00Z'),
  });
  assert.equal(resumed.status, 'completed');
  const afterResume = dailyRoundState(workspace(db));
  assert.equal(afterResume.lastCompletedAt, '2026-12-29T09:00:00.000Z', 'the cursor stays at the file-read cutoff, not the resume time');

  const next = await runRoundForWorkspace(db as never, workspaceId, {
    trigger: 'connected-ai', actorUid: owner.uid, now: new Date('2026-12-29T12:00:00Z'),
  });
  assert.equal(next.status, 'completed');
  assert.equal(documentSince.at(-1), '2026-12-29T09:00:00.000Z', 'the next round looks from the file-read cutoff');
  assert.ok(db.entries('agentRuns').some(entry => (entry.data.documentIds as string[] | undefined)?.includes(lateId)), 'the late file enters the next preparation run');
});

test('a company-scoped round does not advance the workspace file cursor for the next full round', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, {
    timezone: 'UTC', currency: 'USD', lockedUntilDate: '9999-12-31', assistantWorldScope: 'north',
    scheduledWorkflows: { dailyRoundState: { lastCompletedAt: '2026-12-28T09:00:00.000Z' } },
  });
  const bytes = Buffer.from('%PDF-1.4\nfile\n%%EOF\n').toString('base64');
  const fileId = `${workspaceId}-unread-file`;
  db.seed(`documents/${fileId}`, {
    id: fileId, workspaceId, uid: owner.uid, name: `${fileId}.pdf`, fileUrl: `data:application/pdf;base64,${bytes}`, mimeType: 'application/pdf', sizeBytes: 9,
    tags: ['General'], source: 'vault', createdAt: '2026-12-29T08:00:00.000Z', updatedAt: '2026-12-29T08:00:00.000Z',
    metadata: { ocrText: 'Vendor: Unread Co\nInvoice #1\nDate: 2026-12-21\nTotal: $12.00' },
  });
  const original = db.readRows.bind(db);
  const documentSince: string[] = [];
  db.readRows = (async (sql: string, params: unknown[]) => {
    const rows = await original(sql, params) as Array<{ id: string; data?: Record<string, unknown> }>;
    if (!sql.includes('from "documents"')) return rows;
    documentSince.push(String(params[1]));
    return rows.filter(({ data }) => {
      const createdAt = String(data?.createdAt ?? '');
      return createdAt >= String(params[1]) && createdAt > String(params[2]) && createdAt <= String(params[3]);
    });
  }) as typeof db.readRows;

  const scoped = await runRoundForWorkspace(db as never, workspaceId, {
    trigger: 'connected-ai', actorUid: owner.uid, now: new Date('2026-12-29T09:00:00Z'),
  });
  assert.equal(scoped.status, 'completed');
  if (scoped.status === 'completed') assert.equal(scoped.summary.steps.readFiles?.data.skipped, 'assistant_world_scope');
  assert.equal(dailyRoundState(workspace(db)).lastCompletedAt, '2026-12-28T09:00:00.000Z', 'a round that skipped file reading keeps the old cursor');

  const ws = workspace(db);
  const { assistantWorldScope: _scope, ...unscoped } = ws;
  db.seed(`workspaces/${workspaceId}`, unscoped);
  const full = await runRoundForWorkspace(db as never, workspaceId, {
    trigger: 'connected-ai', actorUid: owner.uid, now: new Date('2026-12-29T10:00:00Z'),
  });
  assert.equal(full.status, 'completed');
  assert.equal(documentSince.at(-1), '2026-12-28T09:00:00.000Z', 'the next full round still looks from the old cursor');
  assert.ok(db.entries('agentRuns').some(entry => (entry.data.documentIds as string[] | undefined)?.includes(fileId)), 'the earlier file enters the full round');
});

test('when there is something to say, the round ends with one notice and questions have proposed answers', async () => {
  const db = new MemoryDb();
  seedWorkspace(db, workspaceId, {
    timezone: 'UTC', currency: 'USD', lockedUntilDate: '9999-12-31',
    scheduledWorkflows: {
      dailyRound: { enabled: true, byUid: owner.uid, at: '2026-12-28T00:00:00Z', time: '09:00', days: [2], timezone: 'UTC' },
    },
  });
  // a finished step with a result to tell: the notice text comes from the same summary as the tool answer
  const ws = workspace(db);
  const state = dailyRoundState(ws);
  db.seed(`workspaces/${workspaceId}`, {
    ...ws,
    scheduledWorkflows: {
      ...(ws.scheduledWorkflows as Record<string, unknown>),
      dailyRoundState: {
        ...state,
        current: {
          roundId: 'schedule:2026-12-29', slot: '2026-12-29', trigger: 'schedule',
          startedAt: '2026-12-29T09:00:00.000Z', since: '2026-12-28T00:00:00.000Z', actorUid: owner.uid,
          steps: { fetch: { at: '2026-12-29T09:00:01.000Z', ok: true, data: { sources: 1, fetched: 1, failures: [] } } },
        },
      },
    },
  });
  const outcome = await runRoundForWorkspace(db as never, workspaceId, {
    trigger: 'schedule', actorUid: owner.uid, now: new Date('2026-12-29T09:30:00Z'),
  });
  assert.equal(outcome.status, 'completed');
  if (outcome.status !== 'completed') return;
  assert.match(outcome.summary.message, /Fetched 1 of 1 connected source/);
  const notices = db.entries('notifications');
  assert.equal(notices.length, 1, 'one message at the end');
  assert.equal(notices[0].data.kind, 'workflow.ready');
  assert.equal(notices[0].data.eventKey, `dailyRound:${outcome.summary.roundId}`);
});

describe('The daily round on PostgreSQL', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const floWs = `ws_dr_flo_${tag}`;
  const schedWs = `ws_dr_sched_${tag}`;
  const floOwner = `owner_dr_flo_${tag}`;
  const schedOwner = `owner_dr_sched_${tag}`;
  let db: Firestore;

  before(async () => {
    db = new Firestore({ connectionString: process.env.LF_TEST_DATABASE_URL, max: 4 });
    await db.doc(`workspaces/${floWs}`).create({
      uid: floOwner, name: 'Daily round Flo test', members: [floOwner], currency: 'USD', timezone: 'UTC', lockedUntilDate: '9999-12-31',
    });
    await db.doc(`workspaces/${schedWs}`).create({
      uid: schedOwner, name: 'Daily round timer test', members: [schedOwner], currency: 'USD', timezone: 'UTC', lockedUntilDate: '9999-12-31',
      scheduledWorkflows: {
        dailyRound: { enabled: true, byUid: schedOwner, at: '2026-12-28T00:00:00Z', time: '09:00', days: [2], timezone: 'UTC' },
      },
    });
  });
  after(async () => { await db.terminate(); });

  test('a Flo round runs the same ordered service on PostgreSQL and records trigger flo', async () => {
    const outcome = await runRoundForWorkspace(db, floWs, {
      trigger: 'flo', actorUid: floOwner, now: new Date('2026-12-29T09:00:00Z'),
    });
    assert.equal(outcome.status, 'completed');
    if (outcome.status !== 'completed') return;
    assert.equal(outcome.summary.trigger, 'flo');
    assert.ok(outcome.summary.roundId.startsWith('flo:2026-12-29:'));
    assert.deepEqual(Object.keys(outcome.summary.steps).sort(), ['fetch', 'match', 'monthEnd', 'prepare', 'readFiles', 'record']);
    const stored = dailyRoundState((await db.doc(`workspaces/${floWs}`).get()).data()!);
    assert.equal(stored.current, undefined);
    assert.equal(stored.last?.trigger, 'flo');
    assert.equal(stored.lastCompletedAt, outcome.summary.completedAt);
  });

  test('the scheduled timer runs each owner slot once on PostgreSQL', async () => {
    const now = new Date('2026-12-29T09:30:00Z');
    await runDueDailyRounds(db, { now });
    const state = dailyRoundState((await db.doc(`workspaces/${schedWs}`).get()).data()!);
    assert.equal(state.last?.roundId, 'schedule:2026-12-29');
    assert.equal(state.last?.trigger, 'schedule');
    assert.equal((state as { scheduledSlot?: string }).scheduledSlot, '2026-12-29');
    await runDueDailyRounds(db, { now });
    const after = dailyRoundState((await db.doc(`workspaces/${schedWs}`).get()).data()!);
    assert.equal(after.last?.completedAt, state.last?.completedAt, 'the same slot is not done twice');
  });

  test('Flo offers the round with its cost and runs nothing until the person confirms', { timeout: 60_000 }, async t => {
    let calls = 0;
    const requests: Array<Record<string, unknown>> = [];
    const f = await startAssistantFixture(t, {
      modelClient: () => ({ models: { generateContent: async request => {
        requests.push(request as Record<string, unknown>);
        calls++;
        return calls === 1
          ? { functionCalls: [{ name: 'offer_daily_round', args: {} }] }
          : { text: 'A round run by Flo uses up to 15 AI credits. Press Run now to start it.' };
      } } }),
    });
    const reply = await f.liveTurn('Run the daily round now');
    assert.equal(reply.status, 200, JSON.stringify(reply.json));
    assert.deepEqual(reply.json.dailyRoundOffer, { costCredits: 15 });
    assert.equal((reply.json.answer as string).includes('15 AI credits'), true);
    const config = requests[0].config as { tools: Array<{ functionDeclarations: Array<{ name: string }> }> };
    assert.ok(config.tools[0].functionDeclarations.some(tool => tool.name === 'offer_daily_round'), 'Flo is offered the daily round tool');
    assert.match(JSON.stringify(requests[1].contents), /15 AI credits.*Nothing has run yet/i);
    const state = dailyRoundState((await f.live.doc(`workspaces/${f.workspaceId}`).get()).data()!);
    assert.equal(state.current, undefined, 'the offer does not start the round');
    assert.equal(state.last, undefined, 'the offer does not finish a round');
  });
});
