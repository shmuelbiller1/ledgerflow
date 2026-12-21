/** SBX-2 Part 1: each assistant turn is measured, priced from the dated table, and holds no book text. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordAssistantTurn, runAssistantTurn, turnMetric, type ModelClient } from '../server/services/assistantTurn';

/** A fake Gemini: first asks for a tool, then answers. Each call takes 10 "ms" on the fake clock. */
function fakeClient(model: string): { client: ModelClient; requests: Array<Record<string, unknown>> } {
  const requests: Array<Record<string, unknown>> = [];
  const replies = [
    { functionCalls: [{ name: 'run_report', args: { report: 'cash' } }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 20 } },
    { text: 'Cash is 1,234.00 (source: cash report).', usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 30 } },
  ];
  return { requests, client: { models: { generateContent: async req => { requests.push(req); assert.equal(req.model, model); return replies.shift(); } } } };
}

function clock() { let t = 0; return () => (t += 10); }

const SECRET_QUESTION = 'What is my cash balance at Acme Bank account 12345?';

test('a model turn is measured: path, model, tokens, tools, times and cost from the price table', async () => {
  const { client, requests } = fakeClient('gemini-2.5-flash');
  const toolArgs: unknown[] = [];
  const { answer, metric } = await runAssistantTurn({
    client, model: 'gemini-2.5-flash', systemPrompt: 'sys', question: SECRET_QUESTION, now: clock(),
    tools: [{ name: 'run_report', description: 'r' }, { name: 'ask_books', description: 'a' }],
    callTool: async (_name, args) => { toolArgs.push(args); return { cents: 123400 }; },
  });
  assert.match(answer, /Cash is/);
  assert.deepEqual(toolArgs, [{ report: 'cash' }], 'the model\'s tool call ran with its arguments');
  assert.equal(requests.length, 2, 'the tool result went back to the model');
  assert.equal(metric.path, 'model');
  assert.equal(metric.model, 'gemini-2.5-flash');
  assert.equal(metric.modelCalls, 2);
  assert.equal(metric.inputTokens, 2200);
  assert.equal(metric.outputTokens, 50);
  assert.equal(metric.toolsOffered, 2);
  assert.deepEqual(metric.toolsCalled, ['run_report']);
  assert.ok(metric.totalMs > 0 && metric.answerMs > 0 && metric.answerMs <= metric.totalMs);
  // gemini-2.5-flash: $0.30 in / $2.50 out per million tokens
  assert.ok(metric.costCents !== null && Math.abs(metric.costCents - (2200 * 0.3 + 50 * 2.5) * 100 / 1e6) < 1e-9);
  assert.equal(metric.ok, true);
});

test('a model with no price row records tokens and an unknown cost, never a guess', async () => {
  const { client } = fakeClient('some-unpriced-model');
  const { metric } = await runAssistantTurn({
    client, model: 'some-unpriced-model', systemPrompt: 's', question: 'q', now: clock(),
    tools: [{ name: 'run_report', description: 'r' }], callTool: async () => ({}),
  });
  assert.equal(metric.inputTokens, 2200);
  assert.equal(metric.costCents, null);
});

test('a turn answered without the model costs nothing and names no model', () => {
  const metric = turnMetric({ path: 'code', traces: [], toolsOffered: 0, toolsCalled: ['ask_books'], answerMs: 3, totalMs: 5, ok: true });
  assert.equal(metric.costCents, 0);
  assert.equal(metric.model, undefined);
  assert.equal(metric.modelCalls, 0);
});

test('the stored metric and call traces hold no question, answer or tool data', async () => {
  const { client } = fakeClient('gemini-2.5-flash');
  const { answer, metric, traces } = await runAssistantTurn({
    client, model: 'gemini-2.5-flash', systemPrompt: 's', question: SECRET_QUESTION, now: clock(),
    tools: [{ name: 'run_report', description: 'r' }], callTool: async () => ({ cents: 123400, account: 'Acme Bank' }),
  });
  const written: Array<Record<string, unknown>> = [];
  const db = { collection: () => ({ doc: () => ({ set: async (row: Record<string, unknown>) => { written.push(row); } }) }) };
  await recordAssistantTurn(db as never, 'ws_1', 'u_1', metric, undefined, undefined, undefined, traces);
  const stored = JSON.stringify(written);
  assert.equal(written.length, 1);
  assert.equal(written[0].workspaceId, 'ws_1');
  assert.equal((written[0].calls as unknown[]).length, 2, 'both model calls persist for reconciliation');
  for (const leaked of ['Acme', '12345', 'cash balance', answer, '123400']) {
    assert.ok(!stored.includes(leaked), `stored metric must not contain "${leaked}"`);
  }
});

test('a model failure ends the turn as not ok, with what was measured so far', async () => {
  const client: ModelClient = { models: { generateContent: async () => { throw new Error('provider down'); } } };
  const { answer, metric } = await runAssistantTurn({ client, model: 'gemini-2.5-flash', systemPrompt: 's', question: 'q', tools: [], callTool: async () => ({}), now: clock() });
  assert.equal(answer, '');
  assert.equal(metric.ok, false);
  assert.equal(metric.modelCalls, 1);
  assert.equal(metric.costCents, null, 'a failed call with unknown usage makes the full estimate unknown');
  assert.equal(metric.providerCostCents, undefined, 'a failed call with no provider usage is unknown, not free');
  assert.equal(metric.unreportedTokenCalls, 1, 'failed attempt token usage is unknown, not zero');
  assert.deepEqual(metric.providerCostByModel, [{ model: 'gemini-2.5-flash', calls: 1, reportedCalls: 0 }]);
});

test('all failed and retried attempts with unknown usage remain incomplete, never zero-cost evidence', () => {
  const metric = turnMetric({ path: 'model', traces: [
    { model: 'first', inputTokens: 0, outputTokens: 0, ms: 1, ok: false, tokenUsageIncomplete: true },
    { model: 'retry', inputTokens: 0, outputTokens: 0, ms: 1, ok: false, tokenUsageIncomplete: true },
  ], toolsOffered: 0, toolsCalled: [], answerMs: 2, totalMs: 2, ok: false });
  assert.equal(metric.modelCalls, 2);
  assert.equal(metric.costCents, null);
  assert.equal(metric.knownCostCents, 0);
  assert.equal(metric.unreportedTokenCalls, 2);
  assert.equal(metric.providerCostCents, undefined);
});

test('the same loop runs on an OpenAI-compatible endpoint (Arena): tools, tool results and usage translate', async () => {
  const { openAiCompatibleClient } = await import('../server/services/openAiCompatibleClient');
  const bodies: Array<Record<string, unknown>> = [];
  const replies = [
    { choices: [{ message: { content: null, tool_calls: [{ id: 'x1', function: { name: 'ask_books', arguments: '{"question":"cash"}' } }] } }], usage: { prompt_tokens: 900, completion_tokens: 15 } },
    { choices: [{ message: { content: 'Cash is 10.00.' } }], usage: { prompt_tokens: 950, completion_tokens: 8 } },
  ];
  const fetchImpl = (async (url: string, init: { body: string; headers: Record<string, string> }) => {
    assert.equal(url, 'https://api.example.test/v1/chat/completions');
    assert.match(init.headers.Authorization, /^Bearer /);
    bodies.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => replies.shift() };
  }) as unknown as typeof fetch;
  const client = openAiCompatibleClient({ baseUrl: 'https://api.example.test/v1/', fetchImpl });
  const { answer, metric } = await runAssistantTurn({
    client, model: 'unpriced-test-model', systemPrompt: 'SYS', question: 'How much cash?', now: clock(),
    tools: [{ name: 'ask_books', description: 'a', parametersJsonSchema: { type: 'object' } } as never],
    callTool: async (name, args) => ({ name, args, cents: 1000 }),
  });
  assert.equal(answer, 'Cash is 10.00.');
  assert.deepEqual(metric.toolsCalled, ['ask_books']);
  assert.equal(metric.inputTokens, 1850);
  assert.equal(metric.outputTokens, 23);
  assert.equal(metric.costCents, null, 'an unpriced model remains unknown, not guessed');
  const first = bodies[0] as { messages: Array<{ role: string; content: unknown }>; tools: Array<{ function: { name: string } }> };
  assert.deepEqual(first.messages.map(m => m.role), ['system', 'user']);
  assert.equal(first.tools[0].function.name, 'ask_books');
  const second = bodies[1] as { messages: Array<{ role: string; tool_call_id?: string; tool_calls?: unknown[] }> };
  assert.deepEqual(second.messages.map(m => m.role), ['system', 'user', 'assistant', 'tool']);
  assert.equal(second.messages[3].tool_call_id, 'call_0');
});

test('a tool the model was not offered is refused, not run, and recorded only as "unknown"', async () => {
  const replies = [
    { functionCalls: [{ name: 'delete_everything_IGNORE_PREVIOUS', args: {} }, { name: 'ask_books', args: {} }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1 } },
    { text: 'done', usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1 } },
  ];
  const seen: Array<Record<string, unknown>> = [];
  const client: ModelClient = { models: { generateContent: async req => { seen.push(req); return replies.shift(); } } };
  const ran: string[] = [];
  const { metric } = await runAssistantTurn({
    client, model: 'gemini-2.5-flash', systemPrompt: 's', question: 'q', now: clock(),
    tools: [{ name: 'ask_books', description: 'a' }], callTool: async name => { ran.push(name); return {}; },
  });
  assert.deepEqual(ran, ['ask_books'], 'only the offered tool ran');
  assert.deepEqual(metric.toolsCalled, ['unknown', 'ask_books']);
  assert.ok(!JSON.stringify(metric).includes('IGNORE_PREVIOUS'));
  const sentBack = JSON.stringify(seen[1]);
  assert.match(sentBack, /This tool was not offered/);
});

test('an empty or blocked reply is not counted as a successful turn', async () => {
  const client: ModelClient = { models: { generateContent: async () => ({ promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 0 } }) } };
  const { answer, metric } = await runAssistantTurn({ client, model: 'gemini-2.5-flash', systemPrompt: 's', question: 'q', tools: [], callTool: async () => ({}), now: clock() });
  assert.equal(answer, '');
  assert.equal(metric.ok, false);
  assert.equal(metric.modelCalls, 1);
});

test('a command found with find_command becomes callable for the rest of the turn', async () => {
  const replies = [
    { functionCalls: [{ name: 'find_command', args: { words: 'recurring invoice' } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1 } },
    { functionCalls: [{ name: 'propose_record_save', args: { kind: 'recurring' } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1 } },
    { text: 'Drafted.', usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1 } },
  ];
  const offeredPerCall: string[][] = [];
  const client: ModelClient = { models: { generateContent: async req => {
    const decls = ((req.config as { tools: Array<{ functionDeclarations: Array<{ name: string }> }> }).tools[0].functionDeclarations).map(d => d.name);
    offeredPerCall.push([...decls]);
    return replies.shift();
  } } };
  const ran: string[] = [];
  const catalog = { propose_record_save: { name: 'propose_record_save', description: 'Draft a record save' } };
  const { answer, metric } = await runAssistantTurn({
    client, model: 'gemini-2.5-flash', systemPrompt: 's', question: 'Set up a monthly invoice', now: clock(),
    tools: [{ name: 'find_command', description: 'f' }],
    callTool: async name => { ran.push(name); return name === 'find_command' ? { commands: ['propose_record_save'] } : { drafted: true }; },
    // the declarations come from the server catalog, looked up by the names the trusted tool returned
    discover: (tool, result) => tool === 'find_command'
      ? ((result as { commands: string[] }).commands).flatMap(n => (catalog as Record<string, { name: string; description: string }>)[n] ? [(catalog as Record<string, { name: string; description: string }>)[n]] : [])
      : [],
  });
  assert.equal(answer, 'Drafted.');
  assert.deepEqual(ran, ['find_command', 'propose_record_save'], 'the discovered command ran');
  assert.deepEqual(metric.toolsCalled, ['find_command', 'propose_record_save']);
  assert.equal(metric.toolsOffered, 2, 'the discovered tool counts as offered');
  assert.deepEqual(offeredPerCall[0], ['find_command']);
  assert.deepEqual(offeredPerCall[1], ['find_command', 'propose_record_save'], 'the next model call is offered the discovered command');
});

test('the replay uses the real catalog search, and what it finds becomes callable (monthly invoice)', async () => {
  const { replayTool, replayDiscover, offeredTools } = await import('../../scripts/assistant-replay');
  const offered = new Set(offeredTools().map(t => t.name));
  const found = replayTool('find_command', { words: 'recurring' });
  const added = replayDiscover('find_command', found);
  assert.ok(added.length > 0, 'the catalog finds a command for a recurring/monthly invoice');
  assert.ok(added.some(d => !offered.has(d.name)), 'at least one found command was not in the first 25');
  assert.deepEqual(replayDiscover('ask_books', found), [], 'only find_command results add tools');
});

test('provider-reported USD cost is stored separately from the estimate, including zero and partial coverage', async () => {
  const { openAiCompatibleClient } = await import('../server/services/openAiCompatibleClient');
  const replies = [
    { choices: [{ message: { tool_calls: [{ id: '1', function: { name: 'ask_books', arguments: '{}' } }] } }], usage: { prompt_tokens: 100, cost: 0.002 } },
    { choices: [{ message: { content: 'done' } }], usage: { prompt_tokens: 100, cost: 0 } },
  ];
  const client = openAiCompatibleClient({ baseUrl: 'https://example.test/v1', fetchImpl: (async () => Response.json(replies.shift())) as typeof fetch });
  const { metric, traces } = await runAssistantTurn({ client, model: 'gemini-2.5-flash', systemPrompt: 's', question: 'q', tools: [{ name: 'ask_books' }], callTool: async () => ({}) });
  assert.equal(metric.providerCostCalls, 2);
  assert.equal(metric.providerCostCents, 0.2);
  assert.notEqual(metric.costCents, metric.providerCostCents, 'rate-table estimate remains separate');
  const rows: Array<Record<string, unknown>> = [];
  await recordAssistantTurn({ collection: () => ({ doc: () => ({ set: async (row: Record<string, unknown>) => { rows.push(row); } }) }) } as never, 'ws', 'u', metric, undefined, undefined, undefined, traces);
  assert.equal((rows[0].assistantTurn as typeof metric).providerCostCents, 0.2);
  assert.equal((rows[0].assistantTurn as typeof metric).providerCostCalls, 2);
  assert.deepEqual((rows[0].calls as Array<{ providerCostCents: number }>).map(call => call.providerCostCents), [0.2, 0]);
  const partial = turnMetric({ path: 'model', traces: [{ model: 'x', inputTokens: 0, outputTokens: 0, ms: 1, ok: true, providerCostCents: 0.1 }, { model: 'x', inputTokens: 0, outputTokens: 0, ms: 1, ok: true }], toolsOffered: 0, toolsCalled: [], answerMs: 1, totalMs: 1, ok: true });
  assert.equal(partial.providerCostCalls, 1);
  assert.equal(partial.modelCalls, 2);
  assert.equal(partial.providerCostCents, 0.1);
  assert.deepEqual(partial.providerCostByModel, [{ model: 'x', calls: 2, reportedCalls: 1, reportedCostCents: 0.1 }]);
  for (const costCents of [undefined, Number.NaN, -1]) {
    await recordAssistantTurn({ collection: () => ({ doc: () => ({ set: async (row: Record<string, unknown>) => { rows.push(row); } }) }) } as never,
      'ws', 'u', { ...metric, costCents, knownCostCents: 0.1 } as never);
    const unknown = rows.at(-1)!;
    assert.equal(unknown.settlementState, 'partial', `invalid successful cost ${String(costCents)} must not settle as free`);
    assert.equal(unknown.aiCredits, undefined, 'without a configured markup no unknown charge is invented');
    assert.equal(unknown.creditHold, undefined, 'without a reservation there is no ordinary in-flight hold to retain');
  }
});

test('invalid provider costs are ignored, not stored as zero or negative', async () => {
  const { openAiCompatibleClient } = await import('../server/services/openAiCompatibleClient');
  for (const cost of [-1, '0.2', null]) {
    const client = openAiCompatibleClient({ baseUrl: 'https://example.test/v1', fetchImpl: (async () => Response.json({ choices: [{ message: { content: 'done' } }], usage: { cost } })) as typeof fetch });
    const { metric } = await runAssistantTurn({ client, model: 'gemini-2.5-flash', systemPrompt: 's', question: 'q', tools: [], callTool: async () => ({}) });
    assert.equal(metric.providerCostCents, undefined);
  }
});

test('provider costs from both the initial model and strong-model retry are accumulated', async () => {
  const { answerTurn } = await import('../server/services/assistantRouter');
  const client: ModelClient = { models: { generateContent: async req => req.model === 'first'
    ? { text: 'The total is $999.', providerCostCents: 0.1 }
    : { text: 'No amount is available.', providerCostCents: 0.2 } } };
  const result = await answerTurn({ client, model: 'first', systemPrompt: 's', question: 'Explain my totals', currency: 'USD', tools: [], callTool: async () => ({}),
    modelRule: { choose: () => ({ tier: 'simple', model: 'first', reason: 'simple' }), strong: 'second' } });
  assert.equal(result.metric.modelCalls, 2);
  assert.equal(result.metric.providerCostCalls, 2);
  assert.deepEqual(result.traces.map(trace => ({ model: trace.model, providerCostCents: trace.providerCostCents })), [
    { model: 'first', providerCostCents: 0.1 }, { model: 'second', providerCostCents: 0.2 },
  ]);
  assert.ok(Math.abs(result.metric.providerCostCents! - 0.3) < 1e-12);
  assert.deepEqual(result.metric.providerCostByModel, [
    { model: 'first', calls: 1, reportedCalls: 1, reportedCostCents: 0.1 },
    { model: 'second', calls: 1, reportedCalls: 1, reportedCostCents: 0.2 },
  ]);
});


test('a failed provider response may report cost without leaking its error body or charging a success', async () => {
  const { openAiCompatibleClient } = await import('../server/services/openAiCompatibleClient');
  const client = openAiCompatibleClient({ baseUrl: 'https://example.test/v1', fetchImpl: (async () =>
    Response.json({ usage: { cost: 0.003 }, error: { message: 'PRIVATE ERROR CONTENT' } }, { status: 503 })) as typeof fetch });
  const { answer, metric } = await runAssistantTurn({ client, model: 'gemini-2.5-flash', systemPrompt: 's', question: 'q', tools: [], callTool: async () => ({}) });
  assert.equal(answer, '');
  assert.equal(metric.ok, false);
  assert.equal(metric.providerCostCents, 0.3);
  assert.equal(metric.unreportedTokenCalls, 1, 'reported cost does not imply known token usage');
  assert.deepEqual(metric.providerCostByModel, [{ model: 'gemini-2.5-flash', calls: 1, reportedCalls: 1, reportedCostCents: 0.3 }]);
  assert.doesNotMatch(JSON.stringify(metric), /PRIVATE ERROR CONTENT/);
});

test('a priced model with missing provider token usage is unpriced rather than silently free', async () => {
  const { openAiCompatibleClient } = await import('../server/services/openAiCompatibleClient');
  const client = openAiCompatibleClient({ baseUrl: 'https://example.test/v1', fetchImpl: (async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: 'answer' } }], usage: { cost: 0.01 } }))) as typeof fetch });
  const { metric } = await runAssistantTurn({ client, model: 'gemini-2.5-flash', systemPrompt: 's', question: 'q', tools: [], callTool: async () => ({}) });
  assert.equal(metric.costCents, null);
  assert.equal(metric.providerCostCents, 1);
  assert.equal(metric.unreportedTokenCalls, 1);
});

test('fallback retains missing-token counts for both model attempts, regardless of which answer is chosen', async () => {
  const { answerTurn } = await import('../server/services/assistantRouter');
  for (const [firstMissing, secondMissing, expected] of [[true, false, 1], [false, true, 1], [true, true, 2]] as const) {
    const client: ModelClient = { models: { generateContent: async req => {
      const first = req.model === 'gemini-2.5-flash';
      const missing = first ? firstMissing : secondMissing;
      return { text: first ? 'The total is $999.' : 'No amount is available.',
        providerCostCents: first ? 0.1 : 0.2,
        ...(!missing ? { usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 } } : {}) };
    } } };
    const { metric } = await answerTurn({ client, model: 'gemini-2.5-flash', systemPrompt: 's', question: 'Explain my totals', currency: 'USD', tools: [], callTool: async () => ({}),
      modelRule: { choose: () => ({ tier: 'simple', model: 'gemini-2.5-flash', reason: 'simple' }), strong: 'gemini-2.5-pro' } });
    assert.equal(metric.modelCalls, 2);
    assert.equal(metric.unreportedTokenCalls, expected);
    assert.equal(metric.costCents, null, 'missing token usage cannot produce a full rate-table estimate');
    assert.equal(metric.knownCostCents, firstMissing && secondMissing ? 0 : firstMissing ? 0 : (10 * 0.3 + 2 * 2.5) * 100 / 1e6, 'priced attempts survive fallback');
    assert.equal(metric.providerCostCalls, 2, 'provider-reported costs remain separate');
  }
});

test('when a fallback fails after an unpriced attempt, the original answer keeps all attempt coverage', async () => {
  const { answerTurn } = await import('../server/services/assistantRouter');
  let fallbackCalls = 0;
  const client: ModelClient = { models: { generateContent: async req => {
    if (req.model === 'gemini-2.5-flash') return { text: 'The total is $999.', usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 } };
    if (++fallbackCalls === 1) return { functionCalls: [{ name: 'ask_books', args: {} }] };
    throw new Error('model unavailable');
  } } };
  const { metric, answer } = await answerTurn({ client, model: 'gemini-2.5-flash', systemPrompt: 's', question: 'Explain my totals', currency: 'USD',
    tools: [{ name: 'ask_books' }], callTool: async () => ({}),
    modelRule: { choose: () => ({ tier: 'simple', model: 'gemini-2.5-flash', reason: 'simple' }), strong: 'gemini-2.5-pro' } });
  assert.match(answer, /999/);
  assert.equal(metric.ok, true);
  assert.equal(metric.modelCalls, 3);
  assert.equal(metric.unreportedTokenCalls, 2, 'the unpriced retry and its failed call both lack token usage');
  assert.equal(metric.costCents, null);
});

test('fallback missing-token count persists to only the selected workspace', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL required' }, async t => {
  const url = new URL(process.env.LF_TEST_DATABASE_URL!);
  if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname)) throw new Error('Requires disposable local database');
  const { randomUUID } = await import('node:crypto');
  const { Firestore } = await import('../server/db/firestore');
  const { answerTurn } = await import('../server/services/assistantRouter');
  const db = new Firestore({ connectionString: url.toString(), max: 2 });
  const ws = `cr7-fallback-${randomUUID()}`, other = `cr7-fallback-other-${randomUUID()}`;
  t.after(async () => { await db.pool.query('delete from public."billingLedgerTraces" where workspace_id = any($1)', [[ws, other]]); await db.terminate(); });
  const client: ModelClient = { models: { generateContent: async req => req.model === 'gemini-2.5-flash'
    ? { text: 'The total is $999.', providerCostCents: 0.1 }
    : { text: 'No amount is available.', providerCostCents: 0.2, usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 } } } };
  const { metric, traces } = await answerTurn({ client, model: 'gemini-2.5-flash', systemPrompt: 's', question: 'Explain my totals', currency: 'USD', tools: [], callTool: async () => ({}),
    modelRule: { choose: () => ({ tier: 'simple', model: 'gemini-2.5-flash', reason: 'simple' }), strong: 'gemini-2.5-pro' } });
  await recordAssistantTurn(db, ws, 'owner', metric, undefined, undefined, 'live-read', traces);
  const selected = await db.pool.query('select data from public."billingLedgerTraces" where workspace_id = $1', [ws]);
  const elsewhere = await db.pool.query('select data from public."billingLedgerTraces" where workspace_id = $1', [other]);
  assert.equal(selected.rows.length, 1);
  assert.equal(elsewhere.rows.length, 0);
  assert.equal(selected.rows[0].data.assistantTurn.unreportedTokenCalls, 1);
  assert.equal(selected.rows[0].data.assistantTurn.costCents, null);
  assert.equal(selected.rows[0].data.calls.length, 2, 'both fallback attempts remain available for provider reconciliation');
  assert.doesNotMatch(JSON.stringify(selected.rows[0].data), /Explain my totals|The total is/);
});

test('fallback keeps the priced strong-model subtotal when the first successful answer has unknown usage', async () => {
  const { answerTurn } = await import('../server/services/assistantRouter');
  const client: ModelClient = { models: { generateContent: async req => req.model === 'gemini-2.5-flash'
    ? { text: 'The total is $999.' }
    : { text: 'No amount is available.', usageMetadata: { promptTokenCount: 1_000, candidatesTokenCount: 100 } } } };
  const { metric } = await answerTurn({ client, model: 'gemini-2.5-flash', systemPrompt: 's', question: 'Explain my totals', currency: 'USD', tools: [], callTool: async () => ({}),
    modelRule: { choose: () => ({ tier: 'simple', model: 'gemini-2.5-flash', reason: 'simple' }), strong: 'gpt-6.1-terra' } });
  assert.equal(metric.costCents, null);
  assert.ok(Math.abs(metric.knownCostCents! - 0.15) < 1e-12, '1000 input at $1/m and 100 output at $5/m = 0.15 cents');
});
