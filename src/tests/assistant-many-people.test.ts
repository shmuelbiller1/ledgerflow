/**
 * Many people at once: each answer comes from the asker's own books, and a busy AI provider does not end a turn.
 * The real sandbox routes and database, with a stand-in for the model that answers from what the tools returned.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { openAiCompatibleClient } from '../server/services/openAiCompatibleClient';
import { runAssistantTurn, type ModelClient } from '../server/services/assistantTurn';
import { answerTurn } from '../server/services/assistantRouter';
import { BUSY_WAIT_MS } from '../server/services/aiGateway';
import { cleanupHost, startAssistantFixture, type AssistantFixture } from './helpers/assistantTurnHarness';

interface Part { text?: string; functionResponse?: { response: unknown } }
const parts = (request: unknown) => ((request as { contents: Array<{ parts?: Part[] }> }).contents).flatMap(c => c.parts ?? []);
const nap = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });
const noWait = { sleep: async () => {} };
const busy = () => new Error('Model endpoint answered 429');

describe('A busy AI provider', () => {
  const tools = [{ name: 'propose_invoice_create' }] as Parameters<typeof runAssistantTurn>[0]['tools'];
  const turn = (generateContent: (n: number) => unknown, callTool = async (): Promise<unknown> => ({ ok: true })) => {
    let n = 0;
    const client = { models: { generateContent: async () => generateContent(++n) } } as unknown as ModelClient;
    return runAssistantTurn({ client, model: 'm', systemPrompt: '', tools, question: 'q', callTool, busyRetry: noWait });
  };

  test('"too many requests" twice, then an answer: the person gets the answer', async () => {
    const done = await turn(n => { if (n < 3) throw busy(); return { text: 'Here it is.' }; });
    assert.equal(done.answer, 'Here it is.');
    assert.equal(done.metric.ok, true);
  });

  test('busy right after a draft: the draft is made once, never twice', async () => {
    let drafts = 0;
    const done = await turn(n => {
      if (n === 1) return { functionCalls: [{ name: 'propose_invoice_create', args: {} }] };
      if (n === 2) throw busy();
      return { text: 'Drafted.' };
    }, async () => { drafts++; return { drafted: true }; });
    assert.equal(done.answer, 'Drafted.');
    assert.equal(drafts, 1);
  });

  test('a refusal or a timeout is not asked again; an empty balance neither; a provider that stays busy ends the turn after four tries', async () => {
    for (const [error, tries] of [[new Error('Model endpoint answered 400'), 1], [Object.assign(new Error('timed out'), { name: 'TimeoutError' }), 1], [new Error('Model endpoint answered 402'), 1], [busy(), 4], [new Error('Model endpoint answered 503'), 4]] as const) {
      let calls = 0;
      const done = await turn(() => { calls++; throw error; });
      assert.equal(done.metric.ok, false);
      assert.equal(calls, tries, error.message);
    }
  });
});

describe('The wait the provider asks for', () => {
  const reply = (status: number, headers: Record<string, string> = {}) => new Response(JSON.stringify(status === 200
    ? { model: 'm', choices: [{ message: { content: 'Here it is.' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } } : { error: { message: 'rate limit exceeded' } }), { status, headers });
  const run = async (answers: Response[]) => {
    const waits: number[] = [];
    let calls = 0;
    const client = openAiCompatibleClient({ baseUrl: 'https://provider.test/v1', fetchImpl: (async () => answers[Math.min(calls++, answers.length - 1)].clone()) as unknown as typeof fetch });
    const done = await runAssistantTurn({ client, model: 'm', systemPrompt: '', tools: [], question: 'q', callTool: async () => ({}),
      busyRetry: { sleep: async ms => { waits.push(ms); }, random: () => 0.5 } });
    return { done, waits, calls };
  };

  test('Retry-After is waited in full, with a little spread on top', async () => {
    const { done, waits } = await run([reply(429, { 'retry-after': '3', 'x-arena-rate-limit-dimension': 'rps' }), reply(200)]);
    assert.equal(done.answer, 'Here it is.');
    assert.deepEqual(waits, [3_500]);
  });

  test('a failure that was charged for is not asked again', async () => {
    const charged = new Response(JSON.stringify({ usage: { cost: 0.003 } }), { status: 500 });
    const { calls, done } = await run([charged, reply(200)]);
    assert.deepEqual([calls, done.metric.ok], [1, false]);
  });

  test('without Retry-After the waits grow; a very long one is not waited', async () => {
    assert.deepEqual((await run([reply(503), reply(502), reply(200)])).waits, [500, 1_000]);
    const long = await run([reply(429, { 'retry-after': '45' }), reply(200)]);
    assert.deepEqual([long.calls, long.waits, long.done.metric.ok], [1, [], false]);
  });
});

describe('One turn never waits longer than its budget', () => {
  const modelRule = { choose: () => ({ model: 'simple', tier: 'simple', reason: 'test' }), strong: 'strong' } as unknown as NonNullable<Parameters<typeof answerTurn>[0]['modelRule']>;
  const turn = async (answer: (model: string, call: number) => unknown) => {
    const waits: number[] = [], models: string[] = [];
    const client = { models: { generateContent: async (req: { model: string }) => { models.push(req.model); return answer(req.model, models.length); } } } as unknown as ModelClient;
    const done = await answerTurn({ client, model: 'simple', modelRule, currency: 'USD', systemPrompt: '', question: 'Which invoices look strange to you?',
      tools: [{ name: 'list_records' }] as Parameters<typeof runAssistantTurn>[0]['tools'], callTool: async () => ({ totalCents: 100 }),
      busyRetry: { sleep: async ms => { waits.push(ms); }, random: () => 0.5 } });
    return { done, waits, models, waited: waits.reduce((a, b) => a + b, 0) };
  };
  const wait5 = () => Object.assign(new Error('Model endpoint answered 429'), { status: 429, retryAfterMs: 5_000 });

  test('a provider that is busy before every step: the waits of all steps come out of one budget', async () => {
    const { waits, waited, done } = await turn((_m, n) => { if (n % 2) throw wait5(); return { functionCalls: [{ name: 'list_records', args: { n } }] }; });
    assert.equal(done.metric.ok, false);
    assert.equal(waits.length, 2, 'two waits of 5.5 seconds fit in the budget, a third does not');
    assert.ok(waited <= BUSY_WAIT_MS, `waited ${waited} ms`);
  });

  test('when the simple model stopped because the provider was busy, the strong model is not asked', async () => {
    const { models, waited, done } = await turn(() => { throw wait5(); });
    assert.equal(done.metric.ok, false);
    assert.deepEqual([...new Set(models)], ['simple']);
    assert.ok(waited <= BUSY_WAIT_MS);
  });

  test('when the simple model failed for another reason the strong one is asked, with what is left of the same budget', async () => {
    const { models, waits, waited } = await turn((m, n) => { if (m === 'strong') throw wait5(); if (n === 1) throw wait5(); throw new Error('Model endpoint answered 400'); });
    assert.deepEqual(models, ['simple', 'simple', 'strong', 'strong']);
    assert.equal(waits.length, 2);
    assert.ok(waited <= BUSY_WAIT_MS);
  });
});

describe('Many people asking at the same moment', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const host = cleanupHost();
  const seen: string[] = [];
  let one: AssistantFixture, two: AssistantFixture;
  /** Reads the invoices, waits a random moment so turns overlap, and answers with the invoice numbers it was given. */
  const model = { models: { generateContent: async (request: unknown) => {
    await nap(Math.random() * 40);
    seen.push(JSON.stringify((request as { contents: unknown }).contents));
    const results = parts(request).filter(p => p.functionResponse);
    if (!results.length) return { functionCalls: [{ name: 'list_records', args: { collection: 'invoices', limit: 20 } }] };
    return { text: `Your invoices: ${[...new Set(JSON.stringify(results).match(/INV-[0-9a-f]{8}/g))].join(', ')}.` };
  } } } as unknown as ModelClient;

  before(async () => {
    const options = { modelClient: () => model, turnRateLimit: ((_q, _s, next) => next()) as NonNullable<Parameters<typeof startAssistantFixture>[1]>['turnRateLimit'] };
    one = await startAssistantFixture(host, options);
    two = await startAssistantFixture(host, options);
  });
  after(async () => { await host.run(); });

  /** A question on `one`'s server, for any workspace, as any person: one server serves every company, as in production. */
  const ask = (f: AssistantFixture, uid: string, sandboxId: string, question: string) =>
    one.call('POST', `/api/v1/workspaces/${f.workspaceId}/sandboxes/${sandboxId}/assistant/turn`, { question, turnId: randomUUID() }, { 'x-test-uid': uid });

  test('two companies and two people in one company: 30 questions together, every answer from the right books', async () => {
    // the plan's own counting is part of it: these are ordinary customers, not companies free of limits
    for (const f of [one, two]) await f.live.doc(`workspaces/${f.workspaceId}`).update({ bypassBilling: false });
    const opened = await one.call('POST', `/api/v1/workspaces/${one.workspaceId}/sandboxes`, undefined, { 'x-test-uid': one.teammate });
    assert.equal(opened.status, 201, JSON.stringify(opened.json));
    const colleague = (opened.json.sandbox as { id: string }).id;
    const people = [
      { who: 'owner of company one', f: one, uid: one.owner, sandbox: one.sandboxId, other: two },
      { who: 'colleague in company one', f: one, uid: one.teammate, sandbox: colleague, other: two },
      { who: 'owner of company two', f: two, uid: two.owner, sandbox: two.sandboxId, other: one },
    ];
    seen.length = 0;
    await Promise.all(Array.from({ length: 10 }, (_, i) => people.map(async p => {
      const mark = `mark-${p.f.tag}-${p.uid.slice(-5)}-${i}`;
      const reply = await ask(p.f, p.uid, p.sandbox, `Which invoices look strange to you? ${mark}`);
      assert.equal(reply.status, 200, `${p.who}: ${JSON.stringify(reply.json)}`);
      assert.equal(String(reply.json.answer).includes(`INV-${p.f.tag}`), true, `${p.who} sees their own invoice: ${reply.json.answer}`);
      assert.equal(String(reply.json.answer).includes(`INV-${p.other.tag}`), false, `${p.who} never sees the other company's`);
    })).flat());
    assert.equal(seen.length, 60, 'two model calls for each of the 30 questions');
    for (const request of seen) {
      assert.equal(request.includes(`INV-${one.tag}`) && request.includes(`INV-${two.tag}`), false, 'no model call ever holds two companies\' records');
      assert.equal(new Set(request.match(/mark-[\w-]+/g)).size, 1, 'nor two people\'s questions');
    }
  });

  test('a person cannot ask about another company, nor use a colleague\'s draft', async () => {
    assert.equal((await ask(one, two.owner, one.sandboxId, 'Which invoices look strange to you?')).status >= 400, true);
    assert.equal((await ask(one, one.teammate, one.sandboxId, 'Which invoices look strange to you?')).status >= 400, true);
  });
});
