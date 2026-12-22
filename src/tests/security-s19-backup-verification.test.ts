import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  evaluateSupabaseBackups,
  extractProjectRef,
  fetchSupabaseBackups,
  runBackupVerificationCli,
  sendBackupFailureAlert,
  validateAlertWebhookUrl,
} from '../../scripts/verify-backups';

const NOW_MS = Date.parse('2026-11-19T12:00:00.000Z');

test('S-19: passes when a COMPLETED backup is within the 26h window', () => {
  const result = evaluateSupabaseBackups({
    region: 'us-east-1',
    walg_enabled: true,
    pitr_enabled: false,
    backups: [
      { id: 1, status: 'COMPLETED', inserted_at: '2026-11-19T02:00:00.000Z' },
      { id: 2, status: 'PENDING', inserted_at: '2026-11-19T11:55:00.000Z' },
    ],
  }, { nowMs: NOW_MS });

  assert.equal(result.ok, true);
  assert.equal(result.region, 'us-east-1');
  assert.equal(result.latestBackupAgeHours, 10);
  assert.equal(result.completedBackupCount, 1);
});

test('S-19: passes when PITR is enabled with a fresh physical_backup_data anchor', () => {
  const latestUnix = Math.floor(Date.parse('2026-11-19T11:30:00.000Z') / 1000);
  const result = evaluateSupabaseBackups({
    region: 'eu-central-1',
    walg_enabled: true,
    pitr_enabled: true,
    backups: [],
    physical_backup_data: {
      earliest_physical_backup_date_unix: latestUnix - 86400 * 7,
      latest_physical_backup_date_unix: latestUnix,
    },
  }, { nowMs: NOW_MS, requirePitr: true });

  assert.equal(result.ok, true);
  assert.equal(result.pitrEnabled, true);
  assert.equal(result.latestBackupAgeHours, 0.5);
});

test('S-19: fails closed when backup is stale, missing, malformed, or PITR is disabled under REQUIRE_PITR', () => {
  const stale = evaluateSupabaseBackups({
    walg_enabled: true,
    pitr_enabled: false,
    backups: [{ status: 'COMPLETED', inserted_at: '2026-11-17T00:00:00.000Z' }],
  }, { nowMs: NOW_MS, maxAgeHours: 26 });
  assert.equal(stale.ok, false);
  assert.match(stale.reason, /exceeding the 26h threshold/);

  const noCompleted = evaluateSupabaseBackups({
    walg_enabled: false,
    pitr_enabled: false,
    backups: [{ status: 'FAILED', inserted_at: '2026-11-19T10:00:00.000Z' }],
  }, { nowMs: NOW_MS });
  assert.equal(noCompleted.ok, false);
  assert.match(noCompleted.reason, /No COMPLETED/);

  const pitrRequired = evaluateSupabaseBackups({
    walg_enabled: true,
    pitr_enabled: false,
    backups: [{ status: 'COMPLETED', inserted_at: '2026-11-19T11:00:00.000Z' }],
  }, { nowMs: NOW_MS, requirePitr: true });
  assert.equal(pitrRequired.ok, false);
  assert.match(pitrRequired.reason, /PITR.*disabled/i);

  assert.equal(evaluateSupabaseBackups(null, { nowMs: NOW_MS }).ok, false);
  const valid = { pitr_enabled: false, backups: [{ status: 'COMPLETED', inserted_at: '2026-11-19T11:00:00.000Z' }] };
  assert.equal(evaluateSupabaseBackups(valid, { nowMs: Number.NaN }).ok, false);
  assert.equal(evaluateSupabaseBackups(valid, { nowMs: NOW_MS, maxAgeHours: 0 }).ok, false);
  assert.equal(evaluateSupabaseBackups(valid, { nowMs: NOW_MS, maxAgeHours: Number.NaN }).ok, false);
});

test('S-19: extractProjectRef and validateAlertWebhookUrl reject unsafe URLs', () => {
  assert.equal(extractProjectRef('https://sbxxbbscuwmlkvcvkbxi.supabase.co'), 'sbxxbbscuwmlkvcvkbxi');
  assert.throws(() => validateAlertWebhookUrl('http://hooks.example.com/alert'), /HTTPS/);
  assert.throws(() => validateAlertWebhookUrl('https://user:pass@hooks.example.com/alert'), /credentials/);
  assert.equal(validateAlertWebhookUrl('http://127.0.0.1:9999/hook').hostname, '127.0.0.1');
});

test('S-19: fetchSupabaseBackups and sendBackupFailureAlert talk cleanly to HTTP endpoints without leaking tokens', async () => {
  let seenAuth = '';
  let seenAlertBody = '';
  const server = http.createServer((req, res) => {
    if (req.url === '/v1/projects/publicprojectref/database/backups') {
      seenAuth = String(req.headers.authorization || '');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        region: 'us-east-1',
        walg_enabled: true,
        pitr_enabled: false,
        backups: [{ status: 'COMPLETED', inserted_at: '2026-11-19T11:00:00.000Z' }],
      }));
      return;
    }
    if (req.url === '/alert' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        seenAlertBody = body;
        res.writeHead(204).end();
      });
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const payload = await fetchSupabaseBackups('publicprojectref', 'sbp_secret_token_value', fetch, baseUrl);
    assert.equal(seenAuth, 'Bearer sbp_secret_token_value');
    const evaluated = evaluateSupabaseBackups(payload, { nowMs: NOW_MS });
    assert.equal(evaluated.ok, true);

    const previousToken = process.env.SUPABASE_ACCESS_TOKEN;
    process.env.SUPABASE_ACCESS_TOKEN = 'sbp_secret_token_value';
    try {
      await sendBackupFailureAlert(`${baseUrl}/alert`, 'publicprojectref', {
        ...evaluated,
        ok: false,
        reason: 'Stale backup',
        details: {
          nested: ['sbp_secret_token_value'],
          access_token: 'nested-access-secret',
          text: 'Bearer nested-bearer-secret AGE-SECRET-KEY-1TEST',
        },
      });
    } finally {
      if (previousToken === undefined) delete process.env.SUPABASE_ACCESS_TOKEN;
      else process.env.SUPABASE_ACCESS_TOKEN = previousToken;
    }
    const parsedAlert = JSON.parse(seenAlertBody) as Record<string, unknown>;
    assert.equal(parsedAlert.event, 'ledgerflow.backup_verification_failed');
    assert.equal(seenAlertBody.includes('sbp_secret_token_value'), false);
    assert.equal(parsedAlert.projectRef, 'publicprojectref');
    assert.doesNotMatch(seenAlertBody, /abcdefghijklmnop/);
    assert.doesNotMatch(seenAlertBody, /nested-access-secret/);
    assert.doesNotMatch(seenAlertBody, /nested-bearer-secret/);
    assert.doesNotMatch(seenAlertBody, /AGE-SECRET-KEY-1TEST/);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('S-19: verification rejects an unknown backup mode rather than silently using Supabase', async () => {
  const saved = { mode: process.env.BACKUP_MODE, webhook: process.env.BACKUP_ALERT_WEBHOOK_URL };
  process.env.BACKUP_MODE = 'typo';
  process.env.BACKUP_ALERT_WEBHOOK_URL = '';
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
  try {
    assert.equal(await runBackupVerificationCli([]), 1);
  } finally {
    console.error = original;
    if (saved.mode === undefined) delete process.env.BACKUP_MODE;
    else process.env.BACKUP_MODE = saved.mode;
    if (saved.webhook === undefined) delete process.env.BACKUP_ALERT_WEBHOOK_URL;
    else process.env.BACKUP_ALERT_WEBHOOK_URL = saved.webhook;
  }
  assert.match(errors.join('\n'), /Unsupported BACKUP_MODE/);
});

test('S-19: invalid CLI freshness settings fail before any provider request', async () => {
  const saved = {
    mode: process.env.BACKUP_MODE,
    maxAge: process.env.MAX_BACKUP_AGE_HOURS,
    requirePitr: process.env.REQUIRE_PITR,
  };
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
  try {
    for (const [key, value] of [['REQUIRE_PITR', 'yes'], ['REQUIRE_PITR', 'TRUE'], ['MAX_BACKUP_AGE_HOURS', '0'], ['MAX_BACKUP_AGE_HOURS', 'not-a-number']] as const) {
      process.env.BACKUP_MODE = 'supabase';
      process.env.MAX_BACKUP_AGE_HOURS = '26';
      process.env.REQUIRE_PITR = 'false';
      process.env[key] = value;
      assert.equal(await runBackupVerificationCli([]), 1);
    }
  } finally {
    console.error = original;
    for (const [key, value] of [['BACKUP_MODE', saved.mode], ['MAX_BACKUP_AGE_HOURS', saved.maxAge], ['REQUIRE_PITR', saved.requirePitr]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  assert.equal(errors.length, 4);
  assert.match(errors.join('\n'), /REQUIRE_PITR/);
  assert.match(errors.join('\n'), /MAX_BACKUP_AGE_HOURS/);
});

test('S-19: Management API credentials are never sent to an insecure remote URL', async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    throw new Error('request must not happen');
  };
  await assert.rejects(
    fetchSupabaseBackups('publicprojectref', 'sbp_secret_token_value', fetchImpl, 'http://example.com'),
    /HTTPS/,
  );
  assert.equal(called, false);
});

test('S-19: required PITR cannot be certified by an ordinary completed backup', () => {
  const completed = { status: 'COMPLETED', inserted_at: '2026-11-19T11:59:00.000Z' };
  const withoutAnchor = evaluateSupabaseBackups({ pitr_enabled: true, backups: [completed] }, { nowMs: NOW_MS, requirePitr: true });
  assert.equal(withoutAnchor.ok, false);
  assert.match(withoutAnchor.reason, /PITR.*(?:timestamp|anchor)/i);
  const staleAnchor = evaluateSupabaseBackups({
    pitr_enabled: true,
    backups: [completed],
    physical_backup_data: { latest_physical_backup_date_unix: (NOW_MS / 1000) - 27 * 3600 },
  }, { nowMs: NOW_MS, requirePitr: true });
  assert.equal(staleAnchor.ok, false);
  assert.equal(staleAnchor.latestBackupAgeHours, 27);
  const optional = evaluateSupabaseBackups({ pitr_enabled: true, backups: [completed] }, { nowMs: NOW_MS });
  assert.equal(optional.ok, true);
  assert.match(optional.reason, /completed backup/i);
  assert.doesNotMatch(optional.reason, /PITR active/i);
});

test('S-19: freshness decisions use precise age, and impossible physical timestamps fail closed', () => {
  const completedAtAge = (ageMs: number) => ({ backups: [{ status: 'COMPLETED', inserted_at: new Date(NOW_MS - ageMs).toISOString() }] });
  assert.equal(evaluateSupabaseBackups(completedAtAge(26 * 3600000), { nowMs: NOW_MS }).ok, true);
  assert.equal(evaluateSupabaseBackups(completedAtAge(26 * 3600000 + 1), { nowMs: NOW_MS }).ok, false);
  assert.equal(evaluateSupabaseBackups(completedAtAge(-3600001), { nowMs: NOW_MS }).ok, false);
  assert.equal(evaluateSupabaseBackups({ pitr_enabled: true, physical_backup_data: { latest_physical_backup_date_unix: 9e15 } }, { nowMs: NOW_MS, requirePitr: true }).ok, false);
});

test('SEC-11: the nightly check fails (and so alerts the owner) when it cannot look, instead of passing with a warning', async () => {
  const { readFileSync } = await import('node:fs');
  const workflow = readFileSync('.github/workflows/backup-verify.yml', 'utf8');
  assert.match(workflow, /cron: '\d+ \d+ \* \* \*'/, 'it runs every day');
  assert.match(workflow, /npx tsx scripts\/verify-backups\.ts\s*$/m, 'the check runs without --skip-if-unconfigured');
  assert.doesNotMatch(workflow, /--skip-if-unconfigured/);
  const { runBackupVerificationCli } = await import('../../scripts/verify-backups');
  const saved = { token: process.env.SUPABASE_ACCESS_TOKEN, ref: process.env.SUPABASE_PROJECT_REF };
  delete process.env.SUPABASE_ACCESS_TOKEN;
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
  try {
    assert.equal(await runBackupVerificationCli([]), 1, 'no token: the run fails');
  } finally {
    console.error = original;
    if (saved.token !== undefined) process.env.SUPABASE_ACCESS_TOKEN = saved.token;
    if (saved.ref !== undefined) process.env.SUPABASE_PROJECT_REF = saved.ref;
  }
  assert.match(errors.join('\n'), /SUPABASE_ACCESS_TOKEN/);
});
