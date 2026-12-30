/**
 * AUD-05: every background job is listed once (src/server/jobs/jobRegistry.ts), and Vercel and a
 * standalone server run that one list the same way.
 *
 * Hand-worked inventory, as found before the change (main, 22 Oct):
 *
 *   job                 | Vercel: GET /api/cron/daily, "10 6 * * *" | standalone (`npm start`, serveApp.ts)
 *   --------------------+--------------------------------------------+------------------------------------
 *   maintenance         | daily 06:10 UTC                            | setInterval 24 h from boot
 *   recurring           | daily 06:10 UTC                            | once at boot only
 *   errorDigest         | daily 06:10 UTC                            | setInterval 24 h from listen
 *   notifications       | daily 06:10 UTC                            | never
 *   reminders           | daily 06:10 UTC                            | never
 *   statements          | daily 06:10 UTC                            | never
 *   scheduledReports    | daily 06:10 UTC                            | never
 *   ledgerHealth        | daily 06:10 UTC                            | never
 *   bookAlerts          | daily 06:10 UTC                            | never
 *   assetReminders      | daily 06:10 UTC                            | never
 *   watches             | daily 06:10 UTC                            | never
 *   notificationDigest  | daily 06:10 UTC                            | never
 *   retention           | daily 06:10 UTC                            | never
 *
 *   The standalone timers wrote no jobRuns/daily_latest record either, so Settings → Schedule and the
 *   status page said nothing ran. By hand, on both: POST /api/v1/system/recurring/process (recurring)
 *   and POST /api/v1/system/telemetry/errors/digest (errorDigest), admin or CRON_SECRET.
 *
 * After: all 13, in that order, daily at 06:10 UTC through runCron('daily') on both — Vercel Cron
 * calling /api/cron/daily, the standalone timer (jobs/standaloneScheduler.ts) calling it directly
 * after claiming the run in the database. The one difference left is deliberate and recorded in the
 * registry: a standalone server also makes recurring drafts once at start-up. The two by-hand admin
 * routes stay.
 */
import test, { describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { BACKGROUND_JOBS, CRON_SCHEDULES, jobsFor, runCron, type BackgroundJob } from '../server/jobs/jobRegistry';
import { claimRun, nextRunAfter, startStandaloneScheduler } from '../server/jobs/standaloneScheduler';
import { isJobScheduleConfigured, isStandaloneSchedulerRunning, markStandaloneScheduler } from '../server/jobs/schedulerState';
import { cronRouter, CRON_MOUNT } from '../server/routes/cronRoutes';
import type { Firestore } from '../server/db/firestore';
import { allServerFilesWithEntry } from '../../scripts/source-sets.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

/** the inventory above, as data: id, schedule, and where it is triggered */
const HAND_WORKED = [
  'maintenance', 'recurring', 'errorDigest', 'notifications', 'reminders', 'statements', 'scheduledReports',
  'ledgerHealth', 'bookAlerts', 'assetReminders', 'watches', 'notificationDigest', 'outboxSweep',
  'payoutSettlement', // #1513 LB-01: looks up payouts whose transfer never answered
  'integrationSync', 'retention',
  'platformGrantExpiry', // #1335: ends grants past their expiry and restores plan mirrors
  'onboardingEmails', // G-8: delivers the Day 1/3/7 workspace owner ramp
  'floQualityRetention', // FLO-Q D1/D3: the Flo quality and support-content retention sweep
  'sellerMetering', // #1319: daily seller metering snapshots (no invoice, no charge)
  'utilityBills', // Section F: read-only utility bill review proposals
  'recordMatches', // PLAN §20: records certain bank matches where an owner turned it on
  'bankMatching', // Section F: read-only bank line match proposals
  'receiptProcessing', // Section F: read-only unlinked receipt proposals
  'monthEndChecklist', // Section F: read-only month-end checklist proposals
  'partnerWorkSchedules', // #1470 E07: due outside-assistant work schedules draft or remind once per slot
  'dailyRound', // SETUP-FILES-ROUND part 3: the owner's daily round at the chosen time in the books' time zone
  'backgroundJobs', // Section D: recover queued/expired evidence runs and prune private run records
].map(id => id === 'dailyRound'
  ? { id, cron: 'round', path: '/api/cron/round', schedule: '*/15 * * * *', standaloneBoot: false }
  : { id, cron: 'daily', path: `/api/cron/daily`, schedule: '10 6 * * *', standaloneBoot: id === 'recurring' || id === 'outboxSweep' || id === 'partnerWorkSchedules' || id === 'backgroundJobs' });


describe('the registry is the list', () => {
  test('every job, its schedule and where it is triggered, as worked out by hand', () => {
    const rows = BACKGROUND_JOBS.map(job => {
      const cron = CRON_SCHEDULES.find(c => c.id === job.cron);
      assert.ok(cron, `${job.id}: runs on a schedule that exists (${job.cron})`);
      return { id: job.id, cron: job.cron, path: cron!.path, schedule: cron!.schedule, standaloneBoot: Boolean(job.standaloneBootReason) };
    });
    assert.deepEqual(rows, HAND_WORKED);
    assert.equal(new Set(BACKGROUND_JOBS.map(j => j.id)).size, BACKGROUND_JOBS.length, 'each job is listed once');
  });

  test('a job that runs at standalone start-up says why', () => {
    for (const job of BACKGROUND_JOBS.filter(j => j.standaloneBootReason)) {
      assert.ok(job.standaloneBootReason!.length > 40, `${job.id}: a reason a reader can check`);
    }
  });

  test('vercel.json schedules exactly the registry: same paths, same times', () => {
    const vercel = JSON.parse(read('vercel.json')) as { crons?: { path: string; schedule: string }[] };
    const sorted = (list: { path: string; schedule: string }[]) => list.map(c => `${c.path} ${c.schedule}`).sort();
    assert.deepEqual(sorted(vercel.crons || []), sorted(CRON_SCHEDULES.map(c => ({ path: c.path, schedule: c.schedule }))));
  });

  test('the cron route serves exactly the registry paths, and refuses without CRON_SECRET', async () => {
    const routes = (cronRouter.stack as { route?: { path: string; methods: Record<string, boolean> } }[])
      .filter(l => l.route).map(l => `${Object.keys(l.route!.methods).join(',')} ${CRON_MOUNT}${l.route!.path}`);
    assert.deepEqual(routes.sort(), CRON_SCHEDULES.map(c => `get ${c.path}`).sort());

    const app = express();
    app.use(CRON_MOUNT, cronRouter);
    const server = app.listen(0);
    const saved = process.env.CRON_SECRET;
    try {
      delete process.env.CRON_SECRET;
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      for (const cron of CRON_SCHEDULES) {
        const res = await fetch(`${base}${cron.path}`, { headers: { authorization: 'Bearer ' } });
        assert.equal(res.status, 401, `${cron.path}: no secret set, nothing runs from outside`);
      }
      assert.equal(isJobScheduleConfigured({}), isStandaloneSchedulerRunning(), 'without the secret only a running timer counts as set up');
    } finally {
      if (saved === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = saved;
      server.close();
    }
  });
});

describe('no job is started from anywhere else', () => {
  // Shared file set: server.ts, api/, today's src/server and the new area server/commands/routes.
  // Declarations stay in, as the old scan counted them (596 files on main 92162c6a8).
  const files = allServerFilesWithEntry(root, { includeDeclarations: true });
  const sources = new Map(files.map(f => [f, read(f)]));
  /** the by-hand admin routes; they call the job function directly, on purpose */
  const MANUAL = new Map([['src/server/routes/adminRoutes.ts', ['processAllRecurring', 'processErrorDigest']]]);

  test('every handler-shaped export in the services is a registered job', () => {
    const registered = new Set(BACKGROUND_JOBS.map(j => j.run.name));
    const found: string[] = [];
    for (const [file, src] of sources) {
      if (!file.startsWith('src/server/services/') && !/^src\/areas\/[^/]+\/server\//.test(file)) continue;
      for (const m of src.matchAll(/export\s+async\s+function\s+(runDaily\w*|processAll\w*|run\w*Jobs|process\w*Digest)\s*\(/g)) found.push(m[1]);
    }
    assert.ok(found.length >= BACKGROUND_JOBS.length, `the services were read (${found.length})`);
    assert.deepEqual(found.filter(name => !registered.has(name)), [], 'a job function that is not in jobRegistry.ts');
    assert.deepEqual([...registered].sort(), [...new Set(found)].sort(), 'each registered run is an exported service function');
  });

  test('a job function is named only by its service, the registry and the by-hand admin routes', () => {
    const misplaced: string[] = [];
    for (const job of BACKGROUND_JOBS) {
      const name = job.run.name;
      for (const [file, src] of sources) {
        if (file === 'src/server/jobs/jobRegistry.ts' || MANUAL.get(file)?.includes(name)) continue;
        if (src.includes(`function ${name}(`)) continue; // its own service
        if (new RegExp(`\\b${name}\\b`).test(src)) misplaced.push(`${name} in ${file}`);
      }
    }
    assert.deepEqual(misplaced, []);
  });

  test('no repeating timer, and only the scheduler and the cron route run the registry', () => {
    const calls = (re: RegExp) => [...sources].filter(([, src]) => re.test(src)).map(([f]) => f).sort();
    assert.deepEqual(calls(/\bsetInterval\s*\(/), [], 'a repeating timer outside the registry');
    assert.deepEqual(calls(/\brunCron\s*\(/), ['src/server/jobs/jobRegistry.ts', 'src/server/jobs/standaloneScheduler.ts', 'src/server/routes/cronRoutes.ts']);
    assert.deepEqual(calls(/\bstartStandaloneScheduler\s*\(/), ['src/server/http/serveApp.ts', 'src/server/jobs/standaloneScheduler.ts']);
    // one-off timeouts, each for its own reason; a new one is a question for the registry first
    assert.deepEqual(calls(/\bsetTimeout\s*\(/), [
      'src/areas/platform/server/emailSending.ts', // bounded DNS check timeout, not a scheduled job
      'src/areas/platform/server/smtpClient.ts', // SMTP socket inactivity timeout for one send, not a scheduled job
      'src/server/db/pgFirestore.ts', // retry back-off
      'src/server/http/serveApp.ts', // port retry and shutdown deadline
      'src/server/jobs/standaloneScheduler.ts', // the registry's timer
      'src/server/services/FxService.ts', // #629: one-shot deadline for stalled rate service, not a recurring job
      'src/server/services/agentPartner.ts', // #1470 E05: bounded wait while another request opens the grant's review sandbox
      'src/server/services/agentRuns.ts', // one bounded wait per early retry inside the request's waitUntil task
      'src/server/services/conversationStore.ts', // retry back-off when several Flo turns save at once (#1126)
      'src/server/services/deepAuditWorker.ts', // one simulated wait per request after commit, not a scheduled job
      'src/server/utils/retryWithBackoff.ts', // F-27: one wait between tries of a single FX/AI read, not a scheduled job
      'src/server/utils/safeFetch.ts', // request time-out
    ]);
  });
});

describe('the standalone timer', () => {
  after(() => markStandaloneScheduler(false));

  const fakeClock = (start: string) => {
    let now = new Date(start);
    const timers: { fn: () => void; at: number }[] = [];
    return {
      now: () => now,
      setTimer: (fn: () => void, ms: number) => { timers.push({ fn, at: now.getTime() + ms }); },
      timers,
      /** moves the clock to the earliest timer and fires it */
      fireNext: async () => {
        timers.sort((a, b) => a.at - b.at);
        const next = timers.shift()!;
        now = new Date(next.at);
        next.fn();
        for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
      },
    };
  };

  test('the next run: today if the time has not come, otherwise tomorrow; minute steps run on the next step; other cron shapes are refused', () => {
    assert.equal(nextRunAfter('10 6 * * *', new Date('2026-10-22T03:00:00Z')).toISOString(), '2026-10-22T06:10:00.000Z');
    assert.equal(nextRunAfter('10 6 * * *', new Date('2026-10-22T06:10:00Z')).toISOString(), '2026-10-23T06:10:00.000Z');
    assert.equal(nextRunAfter('10 6 * * *', new Date('2026-12-31T23:00:00Z')).toISOString(), '2027-01-01T06:10:00.000Z');
    assert.equal(nextRunAfter('*/15 * * * *', new Date('2026-10-22T03:07:00Z')).toISOString(), '2026-10-22T03:15:00.000Z');
    assert.equal(nextRunAfter('*/15 * * * *', new Date('2026-10-22T03:15:00Z')).toISOString(), '2026-10-22T03:30:00.000Z');
    assert.equal(nextRunAfter('*/5 * * * *', new Date('2026-10-22T03:15:30Z')).toISOString(), '2026-10-22T03:20:00.000Z');
    assert.throws(() => nextRunAfter('0 6 * * 1', new Date()), /only minute-step or daily/);
  });

  test('schedules exactly the registry entries, and a day later every promised job has run once', async () => {
    const clock = fakeClock('2026-10-22T09:00:00Z');
    const ran: string[] = [];
    const booted: string[] = [];
    const claims: string[] = [];
    const written: Record<string, unknown>[] = [];
    const db = { collection: () => ({ doc: () => ({ set: async (row: Record<string, unknown>) => { written.push(row); } }) }) } as unknown as Firestore;
    const stub = (cronId: string): BackgroundJob[] => jobsFor(cronId).map(j => ({ ...j, run: async () => { ran.push(j.id); } }));

    const scheduled = startStandaloneScheduler({
      now: clock.now, setTimer: clock.setTimer,
      claim: async (id, dueAt) => { claims.push(`${id} ${dueAt.toISOString()}`); return true; },
      run: id => runCron(id, { db, jobs: stub(id) }),
      runAtBoot: async id => { booted.push(id); },
    }, {});
    assert.deepEqual(scheduled.map(s => `${s.id} ${s.path} ${s.schedule}`), CRON_SCHEDULES.map(c => `${c.id} ${c.path} ${c.schedule}`));
    assert.deepEqual(scheduled.map(s => s.nextRunAt), ['2026-10-23T06:10:00.000Z', '2026-10-22T09:15:00.000Z']);
    assert.equal(clock.timers.length, CRON_SCHEDULES.length, 'one timer per schedule');
    assert.deepEqual(booted, BACKGROUND_JOBS.filter(j => j.standaloneBootReason).map(j => j.id), 'the start-up pass is the registry\'s');
    assert.ok(isStandaloneSchedulerRunning() && isJobScheduleConfigured({}), 'the status page counts the timer as set up');

    for (let i = 0; i < 100 && !claims.some(claim => claim.startsWith('daily ')); i++) await clock.fireNext();
    const roundClaims = claims.filter(claim => claim.startsWith('round '));
    assert.deepEqual(claims.filter(claim => claim.startsWith('daily ')), ['daily 2026-10-23T06:10:00.000Z']);
    assert.equal(roundClaims[0], 'round 2026-10-22T09:15:00.000Z');
    assert.equal(roundClaims.length > 1, true, 'the round timer runs more than once a day');
    assert.equal(new Set(roundClaims).size, roundClaims.length, 'no round slot was claimed twice');
    const dailyIds = BACKGROUND_JOBS.filter(j => j.cron === 'daily').map(j => j.id);
    assert.deepEqual(ran.filter(id => id !== 'dailyRound').sort(), [...dailyIds].sort(), 'every daily job, once');
    assert.equal(ran.filter(id => id === 'dailyRound').length, roundClaims.length, 'the round job ran for each round slot only');
    assert.equal(written.length, 1, 'the daily run left its record for Settings → Schedule');
    assert.deepEqual(written[0].results, Object.fromEntries(dailyIds.map(id => [id, 'ok'])));
    assert.equal(clock.timers.length, CRON_SCHEDULES.length, 'each armed itself again');
    assert.deepEqual(clock.timers.map(t => new Date(t.at).toISOString()).sort(), ['2026-10-23T06:15:00.000Z', '2026-10-24T06:10:00.000Z']);
  });

  test('a run another server claimed is skipped, and the timer still goes on', async () => {
    const clock = fakeClock('2026-10-22T09:00:00Z');
    let runs = 0;
    startStandaloneScheduler({ now: clock.now, setTimer: clock.setTimer, claim: async () => false, run: async () => { runs++; }, runAtBoot: async () => undefined }, {});
    await clock.fireNext();
    assert.equal(runs, 0);
    assert.equal(clock.timers.length, CRON_SCHEDULES.length);
  });

  test('LF_STANDALONE_JOBS=off: nothing is scheduled, and the status page is not told otherwise', () => {
    const clock = fakeClock('2026-10-22T09:00:00Z');
    const scheduled = startStandaloneScheduler({ now: clock.now, setTimer: clock.setTimer, runAtBoot: async () => assert.fail('no start-up pass') }, { LF_STANDALONE_JOBS: 'off' });
    assert.deepEqual(scheduled, []);
    assert.equal(clock.timers.length, 0);
    assert.equal(isJobScheduleConfigured({}), false);
    assert.equal(isJobScheduleConfigured({ CRON_SECRET: 'x' }), true);
  });
});

const url = process.env.LF_TEST_DATABASE_URL;
describe('the claim (database)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore | undefined;
  const cronId = `test_${crypto.randomBytes(4).toString('hex')}`;
  const dueAt = new Date('2099-01-01T06:10:00Z');

  after(async () => {
    if (!db) return;
    await db.collection('jobRuns').doc(`claim_${cronId}_${dueAt.toISOString()}`).delete();
    await db.terminate();
  });

  test('two servers claiming the same run at once: exactly one gets it', async () => {
    process.env.DATABASE_URL = url;
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    const answers = await Promise.all([claimRun(cronId, dueAt), claimRun(cronId, dueAt), claimRun(cronId, dueAt)]);
    assert.deepEqual(answers.filter(Boolean).length, 1, `one claim wins (${answers.join(', ')})`);
    assert.equal(await claimRun(cronId, dueAt), false, 'and a later one does not');
  });
});
