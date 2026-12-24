/**
 * F-27: retry with backoff for exchange-rate and AI calls — reads that are safe to repeat — and never for posting.
 * Worked by hand (base 250 ms, cap 2 000 ms, full jitter with the dice fixed at 1): waits 250, 500, 1000, 2000, 2000.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { backoffDelay, isTransientError, retryWithBackoff } from '../server/utils/retryWithBackoff';
import { FxService } from '../server/services/FxService';
import { tracedClient, withModelRetry, type AiCallTrace } from '../server/services/aiGateway';

const noWait = { sleep: async () => {}, random: () => 1 };

describe('F-27: the retry helper', () => {
  test('the wait doubles from the base and stops at the cap', () => {
    assert.deepEqual([1, 2, 3, 4, 5].map(n => backoffDelay(n, 250, 2000, () => 1)), [250, 500, 1000, 2000, 2000]);
    assert.equal(backoffDelay(3, 250, 2000, () => 0.5), 500, 'full jitter: half of the 1000 ms window');
    assert.equal(backoffDelay(1, 250, 2000, () => 0), 0);
  });

  test('passing failures are retried; refusals and bad answers are final', () => {
    for (const transient of [{ status: 503 }, { status: 429 }, { statusCode: 502 }, { status: '504' }, { code: 'ECONNRESET' }, { name: 'TimeoutError' },
      new Error('The rate service answered 503'), new Error('API responded with 429: slow down'), new Error('Model endpoint answered 500'),
      new Error('The rate service did not answer in time'), new Error('safeFetch: request to x timed out.'), new Error('fetch failed'),
      new Error('DNS resolution failed for host x', { cause: { code: 'EAI_AGAIN' } })]) {
      assert.equal(isTransientError(transient), true, JSON.stringify(transient) + String(transient));
    }
    for (const final of [{ status: 400 }, { status: 401 }, { status: 403 }, { status: 404 }, { status: 422 }, new Error('API responded with 404: no such day'),
      new Error("Hostname 'evil.test' is not in the allowed destinations list."), new Error('SSRF Prevention: Access to private/reserved IP (10.0.0.1) is strictly forbidden.'),
      new Error('Validation Failed: lines do not balance'), null, undefined, 'oops']) {
      assert.equal(isTransientError(final), false, String(final));
    }
  });

  test('a passing failure is asked again, up to the attempt limit, with the doubling waits', async () => {
    const waits: number[] = [];
    let calls = 0;
    const answer = await retryWithBackoff(async () => { calls++; if (calls < 3) throw { status: 503 }; return 'ok'; },
      { ...noWait, sleep: async ms => { waits.push(ms); } });
    assert.deepEqual([answer, calls, waits], ['ok', 3, [250, 500]]);

    calls = 0;
    await assert.rejects(retryWithBackoff(async () => { calls++; throw Object.assign(new Error('busy'), { status: 503 }); }, noWait), /busy/);
    assert.equal(calls, 3, 'three tries, then the last error as it was');
  });

  test('a refusal is thrown at once, with no second call', async () => {
    let calls = 0;
    await assert.rejects(retryWithBackoff(async () => { calls++; throw Object.assign(new Error('bad request'), { status: 400 }); }, noWait), /bad request/);
    assert.equal(calls, 1);
  });

  test('each hung attempt is aborted and bounded by the remaining overall budget', async () => {
    let calls = 0;
    const started = Date.now();
    await assert.rejects(retryWithBackoff((_attempt, signal) => new Promise((_resolve, reject) => {
      calls++;
      signal?.addEventListener('abort', () => reject(Object.assign(new Error('provider aborted'), { name: 'AbortError' })), { once: true });
    }), { attempts: 3, budgetMs: 80, baseDelayMs: 0, maxDelayMs: 0 }));
    assert.equal(calls, 1, 'the first attempt consumes the bounded budget and no retry begins');
    assert.ok(Date.now() - started < 500, 'a promise that never settles cannot hang the request');
  });

  test('an attempt that ignores its abort signal still rejects at the configured deadline', async () => {
    const started = Date.now();
    await assert.rejects(retryWithBackoff(() => new Promise<never>(() => {}), {
      attempts: 1, budgetMs: 60, baseDelayMs: 0, maxDelayMs: 0,
    }), /timed out/i);
    assert.ok(Date.now() - started < 500, 'an uncooperative promise cannot exceed the retry budget');
  });

  test('no retry starts past the time budget', async () => {
    let clock = 0;
    let calls = 0;
    await assert.rejects(retryWithBackoff(async () => { calls++; clock += 900; throw { status: 503 }; },
      { ...noWait, now: () => clock, sleep: async ms => { clock += ms; }, budgetMs: 1500 }));
    // first try ends at 900; its 250 ms wait ends at 1150 < 1500 → second try ends at 2050; no third
    assert.equal(calls, 2);
  });
});

describe('F-27: exchange rates', () => {
  const real = { transport: FxService.transport, timeoutMs: FxService.timeoutMs, retry: FxService.retry };
  afterEach(() => Object.assign(FxService, real));

  test('a 503 then an answer gives the live rate (asked twice)', async () => {
    let calls = 0;
    FxService.retry = noWait;
    FxService.transport = async () => { calls++; if (calls === 1) throw new Error('The rate service answered 503'); return { rates: { ZAR: 18.4 } }; };
    assert.equal(await FxService.getRate('USD', 'ZAR'), 18.4);
    assert.equal(calls, 2);
  });

  test('a refusal is not repeated, and still no rate is invented', async () => {
    let calls = 0;
    FxService.retry = noWait;
    FxService.transport = async () => { calls++; throw new Error('The rate service answered 404'); };
    await assert.rejects(FxService.getRatesForBase('XTS'), /not available/);
    assert.equal(calls, 1);
  });

  test('a service that stays down is asked three times, then "not available"', async () => {
    let calls = 0;
    FxService.retry = noWait;
    FxService.transport = async () => { calls++; throw Object.assign(new Error('reset'), { code: 'ECONNRESET' }); };
    await assert.rejects(FxService.getRate('USD', 'MXN'), /not available/);
    assert.equal(calls, 3);
  });
});

describe('F-27: a provider with a fallback behind it is asked once (Codex on #1122)', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src/server/routes/externalDataRoutes.ts'), 'utf8');
  test('Frankfurter and both daily-file mirrors are single tries; only a lone provider (apilayer) retries', () => {
    assert.match(src, /export const RETRY_IN_CHAIN = \{ attempts: 1 \} as const;/);
    assert.match(src, /`frankfurter_\$\{urlKey\(url\)\}`, ttlMs, FREE_FX_HOSTS, RETRY_IN_CHAIN\)/);
    assert.match(src, /`freefx_\$\{urlKey\(url\)\}`, ttlMs, FREE_FX_HOSTS, RETRY_IN_CHAIN\)/);
    assert.match(src, /`currency_\$\{urlKey\(url\)\}`, ttlMs\)\);/, 'the keyed currency API has nothing behind it: default retries');
  });

  test('by hand: the free chain (3 Frankfurter + 2 mirrors) stalls at most 5 x 10 s = 50 s, inside the 60 s limit; one try each', async () => {
    let calls = 0;
    const timeouts: number[] = [];
    let clock = 0;
    for (let provider = 0; provider < 5; provider++) {
      await assert.rejects(retryWithBackoff(async () => { calls++; clock += 10_000; throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); },
        { attempts: 1, sleep: async () => { throw new Error('no wait in a chain'); } }));
      timeouts.push(clock);
    }
    assert.equal(calls, 5);
    assert.equal(timeouts.at(-1), 50_000);
    // the lone provider: a 10 s stall, one retry, and no third try past its 20 s budget
    let lone = 0;
    let now = 0;
    await assert.rejects(retryWithBackoff(async () => { lone++; now += 10_000; throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); },
      { attempts: 3, baseDelayMs: 250, maxDelayMs: 2_000, budgetMs: 20_000, now: () => now, random: () => 1, sleep: async (ms: number) => { now += ms; } }));
    assert.equal(lone, 2);
    assert.ok(now <= 21_000, `lone provider gave up at ${now} ms`);
  });
});

describe('F-27: AI model calls', () => {
  test('a 429 is retried and every attempt is traced; the failed one costs nothing', async () => {
    let calls = 0;
    const client = { models: { async generateContent(_request: unknown) {
      calls++;
      if (calls === 1) throw Object.assign(new Error('Resource exhausted'), { status: 429 });
      return { text: 'ok', usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } };
    } } };
    const traces: AiCallTrace[] = [];
    let tick = 0;
    const ai = withModelRetry(tracedClient(client, traces, () => (tick += 10)), noWait)!;
    const reply = await ai.models.generateContent({ model: 'gemini-2.5-flash', contents: 'hi' }) as { text: string };
    assert.equal(reply.text, 'ok');
    assert.deepEqual(traces.map(t => [t.ok, t.inputTokens, t.outputTokens]), [[false, 0, 0], [true, 10, 5]]);
  });

  test('the AI provider receives an abort signal for a hung attempt', async () => {
    let calls = 0;
    let aborted = false;
    const client = { models: { async generateContent(request: unknown) {
      calls++;
      const config = (request as { config?: { abortSignal?: AbortSignal } }).config;
      return new Promise((_resolve, reject) => config?.abortSignal?.addEventListener('abort', () => {
        aborted = true;
        reject(Object.assign(new Error('provider request aborted'), { name: 'AbortError' }));
      }, { once: true }));
    } } };
    await assert.rejects(withModelRetry(client, { budgetMs: 30, baseDelayMs: 0, maxDelayMs: 0 })!.models.generateContent({ model: 'test' }));
    assert.equal(calls, 1);
    assert.equal(aborted, true);
  });

  test('a refused request (400) is not repeated', async () => {
    let calls = 0;
    const client = { models: { async generateContent(_request: unknown) { calls++; throw Object.assign(new Error('Invalid argument'), { status: 400 }); } } };
    const ai = withModelRetry(tracedClient(client, []), noWait)!;
    await assert.rejects(ai.models.generateContent({ model: 'm', contents: 'x' }), /Invalid argument/);
    assert.equal(calls, 1);
  });

  test('no client stays no client', () => {
    assert.equal(withModelRetry(null), null);
  });
});

describe('F-27: never for posting', () => {
  /** The only files allowed to import the retry helper: reads from outside services. Review before adding one. */
  const REVIEWED = new Set([
    'src/server/services/FxService.ts', // exchange-rate GET
    'src/server/routes/externalDataRoutes.ts', // currency and tax-table GETs through the cache
    'src/server/services/aiGateway.ts', // model calls (they suggest; the server posts)
  ]);

  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'tests' ? [] : walk(full);
    return /\.(ts|tsx)$/.test(entry.name) && !entry.name.includes('.test.') ? [full] : [];
  });

  test('only the reviewed read paths import retryWithBackoff; no command, posting or payment code does', () => {
    const importers = [...walk('src'), 'server.ts']
      .filter(file => fs.existsSync(file) && /from ['"][./]*(?:server\/)?utils\/retryWithBackoff['"]/.test(fs.readFileSync(file, 'utf8')))
      .map(file => file.replaceAll('\\', '/'));
    assert.deepEqual(importers.sort(), [...REVIEWED].sort());
    for (const file of importers) assert.ok(!/\/(commands|posting|payments?)\//.test(file), `${file} is a write path`);
  });

  test('the AI retry wraps the one-shot tasks; the assistant turn only asks a busy provider again (it has its own fallback for the rest)', () => {
    const turn = fs.readFileSync('src/server/services/assistantTurn.ts', 'utf8');
    assert.ok(!/withModelRetry/.test(turn));
    assert.match(turn, /withBusyRetry\(tracedClient\(/, 'outside the trace, so each attempt is recorded');
    for (const file of ['src/server/services/aiBackendService.ts', 'src/server/services/receiptOcr.ts']) {
      assert.match(fs.readFileSync(file, 'utf8'), /withModelRetry\(tracedClient\(/, `${file} retries outside the trace, so each attempt is recorded`);
    }
    // The former brain model call is disabled, not an untraced retry. If it is restored, this
    // assertion fails and the retry/trace and privacy boundaries must be independently reviewed.
    const brain = fs.readFileSync('src/server/routes/brainRoutes.ts', 'utf8');
    assert.match(brain, /LEGACY_AI_UNAVAILABLE/);
    assert.doesNotMatch(brain, /generateContent|withModelRetry|openAiCompatibleClient|\bfetch\s*\(/);
  });
});

test('OpenAI-compatible transport aborts its in-flight request when the retry budget expires', async () => {
  const { openAiCompatibleClient } = await import('../server/services/openAiCompatibleClient');
  let started = 0;
  let observedAbort = false;
  const client = openAiCompatibleClient({ baseUrl: 'https://example.test/v1', timeoutMs: 10_000,
    fetchImpl: ((_input, init) => new Promise((_resolve, reject) => {
      started++;
      init?.signal?.addEventListener('abort', () => {
        observedAbort = true;
        reject(Object.assign(new Error('transport aborted'), { name: 'AbortError' }));
      }, { once: true });
    })) as typeof fetch });
  await assert.rejects(withModelRetry(client, { attempts: 1, budgetMs: 40, baseDelayMs: 0, maxDelayMs: 0 })!.models.generateContent({ model: 'test', contents: [] }));
  assert.equal(started, 1);
  assert.equal(observedAbort, true, 'overall retry timeout must cancel the real HTTP request, not only stop waiting for it');
});

test('OpenAI-compatible transport preserves the shorter transport timeout and direct cancellation', async () => {
  const { openAiCompatibleClient } = await import('../server/services/openAiCompatibleClient');
  let aborts = 0;
  const client = openAiCompatibleClient({ baseUrl: 'https://example.test/v1', timeoutMs: 30,
    fetchImpl: ((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborts++;
        reject(Object.assign(new Error('transport aborted'), { name: 'AbortError' }));
      }, { once: true });
    })) as typeof fetch });
  // Keep a referenced timer alive: AbortSignal.timeout alone does not keep Node running.
  const keepAlive = setTimeout(() => {}, 1_000);
  try {
    await assert.rejects(withModelRetry(client, { attempts: 1, budgetMs: 1_000, baseDelayMs: 0, maxDelayMs: 0 })!.models.generateContent({ model: 'test', contents: [] }));
    const controller = new AbortController();
    const call = client.models.generateContent({ model: 'test', contents: [], config: { abortSignal: controller.signal } });
    controller.abort();
    await assert.rejects(call);
    assert.equal(aborts, 2);
  } finally { clearTimeout(keepAlive); }
});
