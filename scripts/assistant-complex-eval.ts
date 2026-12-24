/**
 * The hard assistant test: the complex books (scripts/eval/complexBooks.ts) in a real PostgreSQL test database,
 * asked through the real assistant route, tools, model rule and drafts, with a real model behind them.
 *
 *   LF_TEST_DATABASE_URL=… NODE_USE_ENV_PROXY=1 ASSISTANT_EVAL_BASE_URL=https://api.arena.ai/v1 \
 *   npx tsx scripts/assistant-complex-eval.ts --write
 *
 * ASSISTANT_EVAL_SETUPS: `simple>strong` pairs, comma separated. The default is what the site runs, and Luna by itself:
 *   gpt-6-luna>gpt-6.1-terra,full:gpt-6-luna>gpt-6-luna
 * A setup that starts with `full:` gives the model every reading tool the site already has (the assistant token's
 * own tools) and leaves out the site's shortcut answers. The site gives its chat fewer: the difference between the
 * two rows is what those closed doors cost, and what is still wrong with `full:` is the model.
 * ASSISTANT_EVAL_PARALLEL (default 8) sets how many copies of the books answer at the same time.
 * ASSISTANT_EVAL_CURRENCY=KWD or JPY keeps the same books in a currency with three digits or none (not written to docs).
 * ASSISTANT_EVAL_CATEGORIES=unseen · ASSISTANT_EVAL_CASES=id1,id2 · ASSISTANT_EVAL_REPEATS=3 · ASSISTANT_EVAL_MAX_CALLS (default 900)
 * The key is never read here: the session's network proxy adds it. Without NODE_USE_ENV_PROXY=1 Node goes round
 * that proxy and every call answers 401, so the run stops at the first one instead of scoring the models 0.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { buildComplexBooks, COMPLEX_TODAY, complexTruth, removeComplexBooks, seedComplexBooks } from './eval/complexBooks';
import { complexCases, type ComplexCase, type ComplexOutcome, type Step } from './eval/complexCases';
import type { ModelClient } from '../src/server/services/assistantTurn';

/** The books' day is fixed: `new Date()` starts at noon UTC on that day and runs on normally. */
let fixedBy = 0;
export function fixToday(day: string): () => void {
  if (fixedBy++) return () => { fixedBy--; }; // several books open at once share one clock
  const Real = globalThis.Date, shift = Real.now() - Real.parse(`${day}T12:00:00Z`);
  globalThis.Date = class extends Real {
    constructor(...args: unknown[]) { super(...((args.length ? args : [Real.now() - shift]) as [number])); }
    static now() { return Real.now() - shift; }
  } as DateConstructor;
  return () => { fixedBy--; globalThis.Date = Real; };
}

export interface ComplexTurn { outcome: ComplexOutcome; status: number; path: string; models: string[]; ms: number }

/** What one question used: the tools it called and the models that answered. */
interface Seen { tools: ComplexOutcome['tools']; models: string[] }
const nothingSeen = (): Seen => ({ tools: [], models: [] });

/** The books behind the real routes. `client` answers for the model; `ask` runs one case in a sandbox of its own. */
export async function openComplexBooks(client: () => ModelClient | null) {
  const restoreDate = fixToday(COMPLEX_TODAY);
  const { cleanupHost, startAssistantFixture } = await import('../src/tests/helpers/assistantTurnHarness');
  const host = cleanupHost(), books = buildComplexBooks(process.env.ASSISTANT_EVAL_CURRENCY || 'USD');
  const f = await startAssistantFixture(host, { modelClient: client, turnRateLimit: (_req, _res, next) => next() });
  const close = async () => { await removeComplexBooks(f.live, f.workspaceId, books); await host.run(); restoreDate(); };
  try {
    // the fixture's own few rows are not part of these books
    for (const table of ['invoices', 'customers', 'chartAccounts', 'numberingSeries']) await f.live.pool.query(`delete from public."${table}" where workspace_id = $1`, [f.workspaceId]);
    const { plain } = await seedComplexBooks(f.live, f.workspaceId, f.tag, books);
    const tool = async (name: string, input: unknown) => JSON.parse(plain(JSON.stringify((await f.assistantCall('POST', `/tools/${name}`, input)).json))) as Record<string, unknown>;
    const ask = async (c: Pick<ComplexCase, 'q'>, seen: Seen = nothingSeen()): Promise<ComplexTurn> => {
      const opened = await f.person('POST', '');
      const id = (opened.json.sandbox as { id: string } | undefined)?.id;
      if (!id) throw new Error(`no sandbox: ${JSON.stringify(opened.json)}`);
      try {
        const recent: Array<{ role: 'person' | 'flo'; text: string }> = [];
        const started = performance.now();
        let status = 0, answer = '', path = '';
        for (const question of [c.q].flat()) {
          seen.tools.length = 0; seen.models.length = 0;
          const reply = await f.person('POST', `/${id}/assistant/turn`, { question, turnId: crypto.randomUUID(), ...(recent.length ? { recent } : {}) });
          status = reply.status; answer = plain(String(reply.json.answer ?? '')); path = String(reply.json.path ?? '');
          recent.push({ role: 'person', text: question }, { role: 'flo', text: answer.slice(0, 1500) });
        }
        const review = await f.person('GET', `/${id}`);
        const steps = JSON.parse(plain(JSON.stringify(review.json.steps ?? []))) as Step[];
        return { outcome: { answer, steps: steps.map(s => ({ command: s.command, input: s.input })), tools: JSON.parse(plain(JSON.stringify(seen.tools))) as ComplexOutcome['tools'] }, status, path, models: [...seen.models], ms: Math.round(performance.now() - started) };
      } finally { await f.live.pool.query('delete from sandbox.sandboxes where id = $1', [id]); }
    };
    /** The model with every reading tool, without the chat's shortcuts and limits; drafts land in the sandbox as usual. */
    const askFull = async (c: Pick<ComplexCase, 'q'>, seen: Seen): Promise<ComplexTurn> => {
      const [{ assistantToolsFor, findAssistantCommands }, { stepCommand, stepCommandNames }, { runAssistantTurn }, { assistantFacts }, { renderScreenChat }, { chooseModel, assistantModels }, { ASSISTANT_SYSTEM_PROMPT }] = await Promise.all([
        import('../src/server/services/assistantCatalog'), import('../src/server/commands/sandboxStepCommands'), import('../src/server/services/assistantTurn'), import('../src/server/services/assistantFacts'),
        import('../src/server/services/assistantTurnHandler'), import('../src/server/services/assistantModels'), import('../assistant/systemPrompt.generated'),
      ]);
      const commands = stepCommandNames().map(stepCommand).filter(x => x.roles.some(role => role === 'owner'));
      const opened = await f.person('POST', ''), id = (opened.json.sandbox as { id: string }).id;
      const auth = { authorization: `Bearer ${(opened.json.assistant as { token: string }).token}` };
      const post = async (path: string, body: unknown) => (await f.call('POST', `/api/v1/sandboxes/${id}${path}`, body, auth)).json;
      try {
        const recent: Array<{ role: 'person' | 'flo'; text: string }> = [], started = performance.now(), models = assistantModels();
        let answer = '';
        for (const question of [c.q].flat()) {
          seen.tools.length = 0; seen.models.length = 0;
          const turn = await runAssistantTurn({
            client: client()!, model: chooseModel(question, '', commands, models).model, systemPrompt: ASSISTANT_SYSTEM_PROMPT, question,
            tools: assistantToolsFor(commands, question)[0].functionDeclarations as Parameters<typeof runAssistantTurn>[0]['tools'],
            facts: [renderScreenChat(recent), assistantFacts({ today: COMPLEX_TODAY, currency: books.currency, fiscalYearStartMonth: 1 })].filter(Boolean).join('\n\n'),
            callTool: async (name, args) => {
              if (name === 'find_command') return { matches: findAssistantCommands(commands, String(args.words ?? ''), typeof args.limit === 'number' ? args.limit : undefined) };
              if (!name.startsWith('propose_')) return post(`/tools/${name}`, args);
              const command = commands.find(x => `propose_${x.name.replaceAll('.', '_').toLowerCase()}` === name);
              return command ? post('/steps', { command: command.name, input: args }) : { error: 'Unknown command' };
            },
            discover: (name, result) => name === 'find_command' ? ((result as { matches: Array<{ tool: never }> }).matches).map(m => m.tool) : [],
          });
          answer = plain(turn.answer);
          recent.push({ role: 'person', text: question }, { role: 'flo', text: answer.slice(0, 1500) });
        }
        const steps = JSON.parse(plain(JSON.stringify((await f.person('GET', `/${id}`)).json.steps ?? []))) as Step[];
        return { outcome: { answer, steps: steps.map(s => ({ command: s.command, input: s.input })), tools: JSON.parse(plain(JSON.stringify(seen.tools))) as ComplexOutcome['tools'] }, status: 200, path: 'model', models: [...seen.models], ms: Math.round(performance.now() - started) };
      } finally { await f.live.pool.query('delete from sandbox.sandboxes where id = $1', [id]); }
    };
    return { books, truth: complexTruth(books), tool, ask, askFull, close };
  } catch (error) { await close(); throw error; }
}

interface Spend { calls: number; usd: number; unpriced: number; inputTokens: number }

async function main() {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-'); // before the books' day replaces the clock
  const baseUrl = process.env.ASSISTANT_EVAL_BASE_URL;
  if (!baseUrl || !process.env.LF_TEST_DATABASE_URL) { console.error('Set ASSISTANT_EVAL_BASE_URL and LF_TEST_DATABASE_URL; see the top of this file.'); process.exit(2); }
  const setups = (process.env.ASSISTANT_EVAL_SETUPS ?? 'gpt-6-luna>gpt-6.1-terra,full:gpt-6-luna>gpt-6-luna').split(',').map(s => ({ full: s.trim().startsWith('full:'), pair: s.trim().replace(/^full:/, '').split('>') }));
  const chosen = (process.env.ASSISTANT_EVAL_CASES ?? '').split(',').map(s => s.trim()).filter(Boolean);
  const cats = (process.env.ASSISTANT_EVAL_CATEGORIES ?? '').split(',').map(s => s.trim()).filter(Boolean);
  const repeats = Number(process.env.ASSISTANT_EVAL_REPEATS ?? 1), cap = Number(process.env.ASSISTANT_EVAL_MAX_CALLS ?? 900);
  process.env.ASSISTANT_MODEL_BASE_URL = baseUrl;
  const { openAiCompatibleClient } = await import('../src/server/services/openAiCompatibleClient');
  let spend: Spend = { calls: 0, usd: 0, unpriced: 0, inputTokens: 0 }, total = 0, failed = 0;
  // every try counts: against the cap, and in the calls, failures and cost of the run
  const attempt: typeof fetch = async (input, init) => {
    if (total >= cap) throw new Error(`call cap of ${cap} reached`);
    total++; spend.calls++;
    const res = await fetch(input, init);
    if (!res.ok) failed++;
    const usage = ((await res.clone().json().catch(() => ({}))) as { usage?: { cost?: number; prompt_tokens?: number } }).usage, cost = usage?.cost;
    spend.inputTokens += usage?.prompt_tokens ?? 0;
    if (typeof cost === 'number') spend.usd += cost; else spend.unpriced++;
    return res;
  };
  const metered: typeof fetch = async (input, init) => {
    let res = await attempt(input, init);
    // "too many requests" is this run being in a hurry, not a wrong answer: wait and ask again
    for (let wait = 2_000; res.status === 429 && wait <= 32_000; wait *= 2) {
      await new Promise(resolve => { setTimeout(resolve, Math.max(wait, 1000 * Number(res.headers.get('retry-after') ?? 0)) + (total % 10) * 100); }); // spread, so parallel questions do not return together
      res = await attempt(input, init);
    }
    if (res.status === 401) { console.error('The model endpoint answered 401: no key was added. Run with NODE_USE_ENV_PROXY=1.'); process.exit(3); }
    return res;
  };
  const inner = openAiCompatibleClient({ baseUrl, fetchImpl: metered });
  // each copy of the books has its own model client, so a call is always credited to the question that made it
  const openWorld = async () => {
    const seen = nothingSeen();
    const client: ModelClient = { models: { generateContent: async request => {
      seen.models.push(String((request as { model?: string }).model));
      const reply = await inner.models.generateContent(request);
      for (const call of (reply as { functionCalls?: Array<{ name?: string; args?: Record<string, unknown> }> }).functionCalls ?? []) seen.tools.push({ name: String(call.name), args: call.args ?? {} });
      return reply;
    } } };
    return { ...(await openComplexBooks(() => client)), seen };
  };
  const worlds = [await openWorld()];
  while (worlds.length < Math.max(1, Number(process.env.ASSISTANT_EVAL_PARALLEL ?? 8))) worlds.push(await openWorld());
  const [world] = worlds;
  const out: string[] = [], turns: unknown[] = [], cases = complexCases(world.books, world.truth).filter(c => (!chosen.length || chosen.includes(c.id)) && (!cats.length || cats.includes(c.cat)));
  try {
    const rows: Array<{ label: string; results: Map<string, boolean[]>; spend: Spend; ms: number[]; why: Map<string, string> }> = [];
    for (const { full, pair: [simple, strong] } of setups) {
      process.env.ASSISTANT_MODEL_SIMPLE = simple; process.env.ASSISTANT_MODEL_STRONG = strong; process.env.ASSISTANT_MODEL_OCR = simple;
      spend = { calls: 0, usd: 0, unpriced: 0, inputTokens: 0 };
      const row = { label: `${simple === strong ? simple : `${simple} → ${strong}`} ${full ? 'with every reading tool' : 'on the site today'}`, results: new Map<string, boolean[]>(), spend, ms: [] as number[], why: new Map<string, string>() };
      const queue = cases.flatMap(c => Array.from({ length: repeats }, (_, i) => ({ c, run: i + 1 })));
      await Promise.all(worlds.map(async w => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const { c, run } = next;
          if (total >= cap) { row.why.set(c.id, 'not run: the call cap was reached'); continue; }
          const turn = await (full ? w.askFull : w.ask)(c, w.seen);
          const pass = turn.status === 200 && c.check(turn.outcome);
          row.results.set(c.id, [...(row.results.get(c.id) ?? []), pass]); row.ms.push(turn.ms);
          if (!pass && !row.why.has(c.id)) row.why.set(c.id, `${turn.outcome.steps.length ? `drafted ${turn.outcome.steps.map(s => s.command).join(', ')}; ` : ''}"${turn.outcome.answer.replace(/\s+/g, ' ').slice(0, 170)}"`);
          turns.push({ setup: row.label, case: c.id, cat: c.cat, question: c.q, want: c.want, run, pass, ...turn });
          console.log(`${pass ? 'ok   ' : 'WRONG'} ${row.label} · ${c.id} · ${turn.path} · ${turn.models.at(-1) ?? 'no model'} · ${turn.ms} ms`);
        }
      }));
      rows.push(row);
    }
    const score = (r: (typeof rows)[number], ids: string[]) => { const all = ids.flatMap(i => r.results.get(i) ?? []); return `${all.filter(Boolean).length}/${all.length}`; };
    const cell = (s: string) => s.replace(/[\\|]/g, '\\$&');
    out.push('# The hard assistant test: complex books on the real site code', '', `Generated by \`scripts/assistant-complex-eval.ts\`. ${cases.length} questions, ${repeats} run(s) each; the books' day is ${COMPLEX_TODAY}.`, '',
      '| setup | correct | model calls | billed cost | median time | input tokens a question |', '|---|---|---|---|---|---|',
      ...rows.map(r => `| ${r.label} | ${score(r, cases.map(c => c.id))} | ${r.spend.calls} | ${(r.spend.usd * 100).toFixed(1)}¢${r.spend.unpriced ? ` or more (${r.spend.unpriced} calls without a price)` : ''} | ${((r.ms.sort((x, y) => x - y)[Math.floor(r.ms.length / 2)] ?? 0) / 1000).toFixed(1)} s | ${Math.round(r.spend.inputTokens / Math.max(1, r.ms.length)).toLocaleString('en-US')} |`), '',
      `| kind | ${rows.map(r => r.label).join(' | ')} |`, `|---|${rows.map(() => '---|').join('')}`,
      ...[...new Set(cases.map(c => c.cat))].map(k => `| ${k} | ${rows.map(r => score(r, cases.filter(c => c.cat === k).map(c => c.id))).join(' | ')} |`), '', '## What went wrong', '',
      ...rows.flatMap(r => [`### ${r.label}`, '', '| question | right answer | what it did |', '|---|---|---|', ...cases.filter(c => r.why.has(c.id)).map(c => `| ${cell([c.q].flat().join(' → '))} | ${cell(c.want)} | ${cell(r.why.get(c.id)!)} |`), '']));
    console.log(`\n${out.join('\n')}\nModel calls: ${total} (cap ${cap}); ${failed} failed at the endpoint.`);
    if (process.argv.includes('--write') && world.books.currency === 'USD') {
      fs.mkdirSync('docs/eval/complex', { recursive: true });
      fs.writeFileSync('docs/assistant-complex-eval.md', `${out.join('\n')}\n`);
      fs.writeFileSync(`docs/eval/complex/${stamp}.json`, `${JSON.stringify({ endpoint: new URL(baseUrl).host, repeats, turns }, null, 1)}\n`);
    }
  } finally { await Promise.all(worlds.map(w => w.close())); }
}

if (process.argv[1]?.endsWith('assistant-complex-eval.ts')) await main().then(() => process.exit(0));
