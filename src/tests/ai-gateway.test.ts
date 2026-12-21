/** The AI gateway (strategic review): only declared fields reach the model; every call is traced and priced from the table. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { AI_TASK_FIELDS, allowedPayload, tracedClient, type AiCallTrace } from '../server/services/aiGateway';

test('a task sends only its declared fields; an unknown task sends nothing', () => {
  const payload = { query: 'cash?', context: 'x', workspaceId: 'ws1', secretNotes: 'do not send', transactions: [1] };
  assert.deepEqual(allowedPayload('parse-query', payload), { query: 'cash?', context: 'x' });
  assert.deepEqual(allowedPayload('nope', payload), {});
  assert.ok(Object.values(AI_TASK_FIELDS).every(fields => !fields.includes('workspaceId')), 'ids never go to the model');
});

test('each model call is recorded with tokens, measured time and the table price; failures too', async () => {
  let clock = 1000;
  const fake = { models: { generateContent: async (req: { model: string }) => {
    clock += 250;
    if (req.model === 'broken') throw new Error('down');
    return { text: '{}', usageMetadata: { promptTokenCount: 1_000_000, candidatesTokenCount: 1_000_000 } };
  } }, other: 'kept' };
  const traces: AiCallTrace[] = [];
  const client = tracedClient(fake, traces, () => clock)!;
  await client.models.generateContent({ model: 'gemini-2.5-flash' });
  await client.models.generateContent({ model: 'unpriced-model' });
  await assert.rejects(client.models.generateContent({ model: 'broken' }), /down/);
  assert.equal(client.other, 'kept');
  assert.deepEqual(traces, [
    { model: 'gemini-2.5-flash', requestedModel: 'gemini-2.5-flash', inputTokens: 1_000_000, outputTokens: 1_000_000, ms: 250, costCents: 280, ok: true },
    { model: 'unpriced-model', requestedModel: 'unpriced-model', inputTokens: 1_000_000, outputTokens: 1_000_000, ms: 250, ok: true },
    { model: 'broken', requestedModel: 'broken', inputTokens: 0, outputTokens: 0, tokenUsageIncomplete: true, ms: 250, ok: false },
  ]);
  assert.equal(tracedClient(null, traces), null);
});

test('missing or invalid token usage stays unpriced while provider-reported cost stays separate', async () => {
  const replies = [
    { text: 'answer', providerCostCents: 2 },
    { text: 'answer', usageMetadata: { promptTokenCount: 10 }, providerCostCents: 3 },
    { text: 'answer', usageMetadata: { promptTokenCount: -1, candidatesTokenCount: 2 } },
    { text: 'answer', usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, cachedContentTokenCount: 6 } },
    { text: 'answer', usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0 } },
  ];
  const traces: AiCallTrace[] = [];
  const client = tracedClient({ models: { generateContent: async (_: { model: string }) => replies.shift() } }, traces)!;
  for (let i = 0; i < 5; i++) await client.models.generateContent({ model: 'gemini-2.5-flash' });
  for (const trace of traces.slice(0, 4)) {
    assert.equal(trace.costCents, undefined, 'unknown/invalid counts are not an estimate of zero');
    assert.equal(trace.tokenUsageIncomplete, true);
  }
  assert.equal(traces[0].providerCostCents, 2);
  assert.equal(traces[1].providerCostCents, 3);
  assert.equal(traces[4].costCents, 0, 'explicit zero token counts remain known zeros');
  assert.equal(traces[4].tokenUsageIncomplete, undefined);
});
