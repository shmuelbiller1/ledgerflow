/**
 * Plays the books in random order for as long as asked (#1659 "A long run"): `npm run play`.
 *
 * The plays are the tests called `*-play-postgres.test.ts`. The normal tests play a few of each; this plays new ones, a fresh
 * number for each, until the time is up. A play that fails is told with its number, so that it can be played again, and what
 * it did is kept in test-results/plays.
 *
 *   npm run play                            ten minutes, all plays in turn
 *   npm run play -- --minutes 60            an hour
 *   npm run play -- --only stock,together   these alone
 *   npm run play -- --steps 80              longer plays (each has a length of its own otherwise)
 *   npm run play -- --from 5000             starts at this number (the clock gives one otherwise)
 *   npm run play -- --together 3            so many at the same time (2 otherwise)
 *
 * It needs LF_TEST_DATABASE_URL, a PostgreSQL on this machine made only for tests.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLAY = /^(.+)-play-postgres\.test\.ts$/;
/** A play that takes longer than this hangs. */
const LONGEST = 6 * 60_000;

/** The names of the plays among these files. */
export const playsOf = files => files.map(f => PLAY.exec(f)?.[1]).filter(Boolean).sort((a, b) => a.localeCompare(b));

/** What was asked for; throws a sentence that says what is wrong. */
export function askedFor(args, plays, now) {
  const asked = { minutes: 10, only: plays, steps: 0, from: now % 1_000_000_000, together: 2 };
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i].replace(/^--/, ''), value = args[i + 1];
    if (!args[i].startsWith('--') || !(name in asked) || value === undefined) throw new Error(`"${args[i]}" is not one of ${Object.keys(asked).map(k => `--${k} <value>`).join(', ')}.`);
    if (name === 'only') {
      asked.only = value.split(',');
      const unknown = asked.only.filter(x => !plays.includes(x));
      if (unknown.length > 0) throw new Error(`There is no play called ${unknown.join(', ')}. There are ${plays.join(', ')}.`);
    } else {
      asked[name] = Number(value);
      const whole = name === 'minutes' || Number.isInteger(asked[name]);
      if (!(asked[name] > 0) || !whole) throw new Error(`--${name} must be a number above zero, not "${value}".`);
    }
  }
  return asked;
}

/** A play leaves made-up books behind and other people's work must not be slowed down: only a database on this machine. */
export function isLocal(url) {
  try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname); } catch { return false; }
}

/** Whether the output of the test runner says that the play was played and held. Skipped or not found is not "held". */
export const held = output => /^# pass [1-9]/m.test(output) && /^# fail 0$/m.test(output) && /^# cancelled 0$/m.test(output) && /^# skipped 0$/m.test(output);

/** Starts plays in turn, `together` at a time, until the time is up; those that run then are waited for. */
export async function playUntil({ only, from, together }, end, clock, playOne) {
  const done = [];
  let next = 0;
  const player = async () => {
    while (clock() < end) {
      const at = next++, one = { name: only[at % only.length], seed: from + at };
      done.push({ ...one, ...await playOne(one) });
    }
  };
  await Promise.all(Array.from({ length: together }, player));
  return done;
}

function runTest({ name, seed }, steps) {
  return new Promise(answer => {
    const env = { SYSTEM_SALT: 'test-ledgerflow-salt-32b-deterministic', ...process.env, NODE_ENV: 'test', LF_PLAY_SEED: String(seed), ...(steps ? { LF_PLAY_STEPS: String(steps) } : {}) };
    const child = spawn(process.execPath, ['--no-concurrent-sparkplug', '--no-concurrent-recompilation', '--import', 'tsx', '--test', '--test-force-exit', '--test-reporter=tap', `src/tests/${name}-play-postgres.test.ts`], { env, timeout: LONGEST });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => { output += text; });
    child.on('error', error => answer({ ok: false, output: String(error) }));
    child.on('close', code => answer({ ok: code === 0 && held(output), output }));
  });
}

async function main() {
  const plays = playsOf(readdirSync('src/tests')), asked = askedFor(process.argv.slice(2), plays, Math.floor(Date.now() / 1000));
  if (!isLocal(process.env.LF_TEST_DATABASE_URL)) throw new Error('Set LF_TEST_DATABASE_URL to a PostgreSQL on this machine that is only for tests.');
  console.log(`Playing ${asked.only.join(', ')} for ${asked.minutes} minutes, from number ${asked.from}.`);
  const kept = join('test-results', 'plays');
  const done = await playUntil(asked, Date.now() + asked.minutes * 60_000, Date.now, async one => {
    const { ok, output } = await runTest(one, asked.steps);
    if (!ok) {
      mkdirSync(kept, { recursive: true });
      const file = join(kept, `${one.name}-${one.seed}.txt`);
      writeFileSync(file, output);
      console.log(`✖ ${one.name} ${one.seed}: what it did is in ${file}. Again: npm run play -- --only ${one.name} --from ${one.seed}${asked.steps ? ` --steps ${asked.steps}` : ''} --together 1 --minutes 0.01`);
    }
    return { ok };
  });
  for (const name of asked.only) {
    const own = done.filter(d => d.name === name), failed = own.filter(d => !d.ok);
    console.log(`${failed.length ? '✖' : '✔'} ${name}: ${own.length} played, ${failed.length} failed${failed.length ? ` (${failed.map(d => d.seed).join(', ')})` : ''}`);
  }
  process.exitCode = done.length > 0 && done.every(d => d.ok) ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
