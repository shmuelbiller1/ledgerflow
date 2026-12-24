/**
 * Runs the setup test: every invented business through the real setup service, graded by what the books could show.
 *
 *   SETUP_EVAL_MODELS=hy4-flash:high,gpt-6-luna npx tsx scripts/setup-eval.ts
 *
 * A model may carry its thinking level after a colon. SETUP_EVAL_CASES picks cases, SETUP_EVAL_REPEATS repeats them,
 * SETUP_EVAL_SECONDS is the time limit (48, as in the app; 0 for none), SETUP_EVAL_MAX_TOKENS is the longest answer, SETUP_EVAL_OUT is the folder for every plan and verdict. Costs money on the configured endpoint (ASSISTANT_EVAL_BASE_URL).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { planBusinessSetup } from '../src/server/services/businessSetup';
import { openAiCompatibleClient } from '../src/server/services/openAiCompatibleClient';
import { SETUP_CASES } from './eval/setupCases';
import { PlanView } from './eval/setupCheck';

const base = process.env.ASSISTANT_EVAL_BASE_URL || 'https://api.arena.ai/v1';
const list = (name: string) => (process.env[name] ?? '').split(',').map(s => s.trim()).filter(Boolean);
const out = process.env.SETUP_EVAL_OUT;
/** The time the app gives a plan (the server is stopped after a minute); 0 for no limit. */
const seconds = Number(process.env.SETUP_EVAL_SECONDS ?? 48);
const chosen = list('SETUP_EVAL_CASES');
const cases = SETUP_CASES.filter(c => !chosen.length || chosen.includes(c.id));

async function runOne(setup: string, c: typeof cases[number], n: number) {
  const [model, effort] = setup.split(':');
  const corrections: string[] = [];
  let cents = 0, calls = 0, outTokens = 0, longest = 0;
  const metered: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body));
    // thinking counts as output: the deepest levels need more room than the app gives
    if (process.env.SETUP_EVAL_MAX_TOKENS) body.max_completion_tokens = Number(process.env.SETUP_EVAL_MAX_TOKENS);
    if (body.messages.length > 2) corrections.push(body.messages.at(-1).content);
    for (let tries = 0; ; tries++) {
      const began = performance.now();
      const res = await fetch(url, { ...init, body: JSON.stringify(body), signal: init?.signal ?? AbortSignal.timeout(600_000) });
      if (res.status === 429 && tries < 6) { await new Promise(done => setTimeout(done, (Number(res.headers.get('retry-after')) || 5) * 1000 + Math.random() * 2000)); continue; }
      const usage = (await res.clone().json().catch(() => ({})) as { usage?: { cost?: number; completion_tokens?: number } }).usage;
      calls++; cents += (usage?.cost ?? 0) * 100; outTokens += usage?.completion_tokens ?? 0; longest = Math.max(longest, performance.now() - began);
      return res;
    }
  };
  const began = performance.now();
  try {
    const { plan, problems, rounds } = await planBusinessSetup(openAiCompatibleClient({ baseUrl: base, fetchImpl: metered, timeoutMs: 600_000 }), model,
      { story: c.story, files: c.files, today: '2026-12-24' }, { thinking: effort, ...(seconds ? { until: performance.now() + seconds * 1000 } : {}) });
    const view = plan && new PlanView(plan, c.old);
    const failed = Object.entries(c.checks).filter(([, check]) => { try { return !view || !check(view); } catch { return true; } }).map(([name]) => name);
    const row = { setup, id: c.id, n, passed: Object.keys(c.checks).length - failed.length, of: Object.keys(c.checks).length, failed, problems, corrections, rounds, cents, calls, outTokens, seconds: Math.round((performance.now() - began) / 1000) };
    if (out) { mkdirSync(out, { recursive: true }); writeFileSync(`${out}/${setup.replace(':', '-')}.${c.id}.${n}.json`, JSON.stringify({ ...row, plan }, null, 1)); }
    console.log(`${setup} ${c.id} ${row.passed}/${row.of} rounds ${rounds} left ${problems.length} ${cents.toFixed(2)}c ${row.seconds}s${failed.length ? ` | ${failed.join('; ')}` : ''}`);
    return row;
  } catch (error) {
    console.log(`${setup} ${c.id} ERROR ${error instanceof Error ? error.message : String(error)}`);
    return { setup, id: c.id, n, passed: 0, of: Object.keys(c.checks).length, failed: ['no answer'], problems: [], rounds: 0, cents, calls, outTokens, seconds: Math.round((performance.now() - began) / 1000) };
  }
}

const jobs = list('SETUP_EVAL_MODELS').flatMap(m => cases.flatMap(c => Array.from({ length: Number(process.env.SETUP_EVAL_REPEATS ?? 1) }, (_, n) => () => runOne(m, c, n + 1))));
const rows: Array<Awaited<ReturnType<typeof runOne>>> = [];
await Promise.all(Array.from({ length: Number(process.env.SETUP_EVAL_PARALLEL ?? 10) }, async () => { for (let job = jobs.shift(); job; job = jobs.shift()) rows.push(await job()); }));
console.log('\n| model | checks passed | businesses all right | no answer | cents per setup | seconds, middle / longest |\n|---|---|---|---|---|---|');
for (const setup of list('SETUP_EVAL_MODELS')) {
  const mine = rows.filter(r => r.setup === setup), sum = (pick: (r: typeof mine[number]) => number) => mine.reduce((total, r) => total + pick(r), 0);
  const times = mine.map(r => r.seconds).sort((a, b) => a - b);
  console.log(`| ${setup} | ${sum(r => r.passed)} of ${sum(r => r.of)} | ${mine.filter(r => r.passed === r.of).length} of ${mine.length} | ${mine.filter(r => !r.rounds).length} | ${(sum(r => r.cents) / mine.length).toFixed(2)} | ${times[times.length >> 1]} / ${times.at(-1)} |`);
}
