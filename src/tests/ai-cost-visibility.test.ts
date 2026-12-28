import test from 'node:test';
import assert from 'node:assert/strict';
import { publicAssistantUsage, publicWorkspaceUsage, type AssistantUsage, type WorkspaceUsage } from '../server/middleware/planCapacity';
import { publicTurnReply } from '../server/services/assistantTurnHandler';

const usage: AssistantUsage = {
  month: '2026-12', turns: 3, modelTurns: 2, inputTokens: 100, outputTokens: 20,
  costCents: 12, providerCostCents: 11, unpricedTurns: 0, failedToday: 1,
  limits: { modelTurns: 50, costCents: 500, failedPerDay: 50 },
  credits: { included: 250, granted: 100, used: 60, left: 290, resetsOn: '2027-01-01', unlimited: false, markup: 0.2 },
};

test('a customer usage answer keeps credits and counts, and loses every cost field', () => {
  const shown = publicAssistantUsage(usage);
  assert.deepEqual(shown.credits, { included: 250, granted: 100, used: 60, left: 290, resetsOn: '2027-01-01', unlimited: false });
  assert.deepEqual(shown.limits, { modelTurns: 50, failedPerDay: 50 });
  const text = JSON.stringify(shown);
  for (const field of ['costCents', 'providerCostCents', 'markup']) assert.equal(text.includes(`"${field}"`), false, field);
});

test('workspace usage removes the assistant cost fields and nothing else', () => {
  const full = {
    plan: 'growth', unlimited: false, seats: { used: 1, limit: 5 }, storageMb: { used: 0, limit: 500 }, assistant: usage,
  } as unknown as WorkspaceUsage;
  const shown = publicWorkspaceUsage(full);
  assert.equal(shown.plan, 'growth');
  assert.equal(shown.assistant.credits?.used, 60);
  assert.equal('costCents' in shown.assistant, false);
  assert.equal('providerCostCents' in shown.assistant, false);
  assert.equal('markup' in (shown.assistant.credits || {}), false);
  assert.equal('costCents' in (shown.assistant.limits || {}), false);
});

test('a stored or replayed turn reply from before the rule loses its cost fields too', () => {
  const stored = { status: 'success', answer: 'ok', usage: { ...usage, providerCostByModel: { x: 1 } } };
  const shown = publicTurnReply(stored);
  assert.equal('providerCostCents' in (shown.usage as Record<string, unknown>), false);
  assert.equal('costCents' in (shown.usage as Record<string, unknown>), false);
  assert.equal('markup' in ((shown.usage as { credits?: Record<string, unknown> }).credits || {}), false);
  assert.equal((shown.usage as { credits?: { used?: number } }).credits?.used, 60);
  assert.equal(publicTurnReply({ status: 'success', answer: 'no usage' }).answer, 'no usage');
});
