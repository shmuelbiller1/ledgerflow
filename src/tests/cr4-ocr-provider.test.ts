import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIBackendService } from '../server/services/aiBackendService';
import { routedModelClient, routedOcrModelClient } from '../server/services/assistantModels';

test('OCR service routes to a configured non-Gemini provider without a Gemini key', async () => {
  const keys = ['GEMINI_API_KEY', 'ASSISTANT_MODEL_SIMPLE', 'ASSISTANT_MODEL_STRONG', 'ASSISTANT_MODEL_OCR', 'ASSISTANT_MODEL_BASE_URL', 'ASSISTANT_MODEL_API_KEY'] as const;
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const fetchBefore = globalThis.fetch;
  let currency = 'JPY';
  const bodies: Array<Record<string, unknown>> = [];
  try {
    for (const key of keys) delete process.env[key];
    process.env.ASSISTANT_MODEL_OCR = 'gpt-6-luna';
    process.env.ASSISTANT_MODEL_BASE_URL = 'https://example.test/v1';
    globalThis.fetch = (async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ currency, total: currency === 'JPY' ? '1,234' : '12.345', confidence: 90 }) } }], usage: { prompt_tokens: 10, completion_tokens: 10, cost: 0.001 } }));
    }) as typeof fetch;
    const payload = { base64Data: Buffer.from('fake image bytes').toString('base64'), mimeType: 'image/png' };
    const traces: import('../server/services/aiGateway').AiCallTrace[] = [];
    const jpy = await AIBackendService.processTask('read-document', payload, traces) as { draft: { totalMinor: number; posted: boolean } };
    assert.equal(jpy.draft.totalMinor, 1234);
    assert.equal(jpy.draft.posted, false);
    currency = 'KWD';
    const kwd = await AIBackendService.processTask('parse-receipt', payload, traces) as { totalMinor: number; totalAmountCents: number };
    assert.equal(kwd.totalMinor, 12345);
    assert.equal(kwd.totalAmountCents, 1234.5);
    assert.equal(traces.length, 2);
    assert.ok(traces.every(trace => trace.model === 'gpt-6-luna' && trace.providerCostCents === 0.1));
    assert.ok(bodies.every(body => body.model === 'gpt-6-luna'));
    delete process.env.ASSISTANT_MODEL_BASE_URL;
    await assert.rejects(AIBackendService.processTask('read-document', payload), /not configured/);
    assert.equal(bodies.length, 2, 'invalid configuration makes no provider call');
  } finally {
    globalThis.fetch = fetchBefore;
    for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
  }
});


test('OCR routing is restricted to the configured priced model and fails closed', async () => {
  const env = { ASSISTANT_MODEL_OCR: 'gemini-3.8-flash' };
  assert.equal(routedOcrModelClient(null, env), null, 'a Gemini model requires its own client');
  const calls: string[] = [];
  const client = routedOcrModelClient({ models: { generateContent: async req => { calls.push(req.model); return {}; } } }, env);
  assert.ok(client);
  await assert.rejects(async () => client.models.generateContent({ model: 'gemini-3.5-flash-lite' }), /not configured/);
  await client.models.generateContent({ model: 'gemini-3.8-flash' });
  assert.deepEqual(calls, ['gemini-3.8-flash']);
  assert.equal(routedOcrModelClient(null, { ASSISTANT_MODEL_OCR: 'unknown-model', ASSISTANT_MODEL_BASE_URL: 'https://example.test' }), null);
  assert.equal(routedOcrModelClient(null, { ASSISTANT_MODEL_OCR: 'gpt-6-luna', ASSISTANT_MODEL_BASE_URL: 'http://example.test' }), null);
});

test('receipts use their own key and address, and another address never gets the main key', async () => {
  const fetchBefore = globalThis.fetch;
  const sent: Array<{ url: string; key: string | null }> = [];
  globalThis.fetch = (async (input, init) => {
    sent.push({ url: String(input), key: new Headers(init?.headers).get('authorization') });
    return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const main = { ASSISTANT_MODEL_SIMPLE: 'gpt-6-luna', ASSISTANT_MODEL_STRONG: 'gpt-6.1-terra', ASSISTANT_MODEL_OCR: 'deepseek-v4p1-flash-1214',
      ASSISTANT_MODEL_BASE_URL: 'https://main.example.test/v1', ASSISTANT_MODEL_API_KEY: 'main-key' };
    const read = async (env: Record<string, string>) => {
      await routedOcrModelClient(null, env)!.models.generateContent({ model: 'deepseek-v4p1-flash-1214', contents: [] });
      return sent.at(-1)!;
    };
    assert.match((await read(main)).key ?? '', /main-key/);
    const ownKey = await read({ ...main, ASSISTANT_MODEL_OCR_API_KEY: 'receipt-key' });
    assert.match(ownKey.url, /^https:\/\/main\.example\.test\//); assert.match(ownKey.key ?? '', /receipt-key/);
    const own = { ...main, ASSISTANT_MODEL_OCR_BASE_URL: 'https://receipts.example.test/v1', ASSISTANT_MODEL_OCR_API_KEY: 'receipt-key' };
    const both = await read(own);
    assert.match(both.url, /^https:\/\/receipts\.example\.test\//); assert.match(both.key ?? '', /receipt-key/);
    const noKey = await read({ ...main, ASSISTANT_MODEL_OCR_BASE_URL: 'https://receipts.example.test/v1' });
    assert.match(noKey.url, /^https:\/\/receipts\.example\.test\//); assert.doesNotMatch(noKey.key ?? '', /main-key/);
    // Flo's own client keeps its key and does not reach the receipt model
    const flo = routedModelClient(null, own)!;
    await flo.models.generateContent({ model: 'gpt-6-luna', contents: [] });
    assert.match(sent.at(-1)!.url, /^https:\/\/main\.example\.test\//); assert.match(sent.at(-1)!.key ?? '', /main-key/);
    await assert.rejects(async () => flo.models.generateContent({ model: 'deepseek-v4p1-flash-1214', contents: [] }), /not configured/);
    assert.equal(routedOcrModelClient(null, { ...own, ASSISTANT_MODEL_OCR_BASE_URL: 'http://receipts.example.test' }), null, 'only https');
  } finally { globalThis.fetch = fetchBefore; }
});
