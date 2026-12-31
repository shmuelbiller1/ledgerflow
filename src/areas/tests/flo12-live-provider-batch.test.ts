/**
 * FLO-12: the batch tool against the real AI provider — the last open piece of the item.
 *
 * The contract suite (`flo12-batch-tool-provider-contract.test.ts`) proves the provider-facing shape
 * without a key. This suite is the live round-trip itself: the real `routedModelClient` (the same
 * client the turn route uses, built from `ASSISTANT_MODEL_*`) asks a real model the whole job, and
 * the model's own `propose_batch` call is drafted through the real turn route into separate review
 * steps. Nothing is accepted: the books stay untouched until the person accepts.
 *
 * It runs only when the provider is configured for the test run, and says so plainly when it is not:
 *
 *   ASSISTANT_MODEL_BASE_URL=https://api.arena.ai/v1 ASSISTANT_MODEL_API_KEY=… \
 *   ASSISTANT_MODEL_SIMPLE=gpt-6-luna ASSISTANT_MODEL_STRONG=gpt-6.1-terra \
 *   NODE_USE_ENV_PROXY=1 LF_TEST_DATABASE_URL=… \
 *   npx tsx --test src/tests/flo12-live-provider-batch.test.ts
 *
 * CI has no key, so it skips there — and the skip message names the variables, so a green run can
 * never be mistaken for a provider round-trip that did not happen.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { routedModelClient } from '../server/services/assistantModels';
import { startAssistantFixture } from './helpers/assistantTurnHarness';

/** The provider the turn route would reach, read the way `assistantModels` reads it. */
const providerConfigured = Boolean(process.env.ASSISTANT_MODEL_BASE_URL
  && process.env.ASSISTANT_MODEL_SIMPLE && process.env.ASSISTANT_MODEL_STRONG);

const SKIP = providerConfigured ? false
  : 'live provider not configured: set ASSISTANT_MODEL_BASE_URL, ASSISTANT_MODEL_API_KEY, ASSISTANT_MODEL_SIMPLE, ASSISTANT_MODEL_STRONG (and NODE_USE_ENV_PROXY=1) to run the real round-trip';

describe('FLO-12 batch drafting against the real provider', { skip: SKIP }, () => {
  test('a real model drafts three new customers as one reviewed batch, and the books stay untouched', { timeout: 120_000 }, async t => {
    // The real client the turn route uses, built from the configured models — no scripted answers.
    const client = routedModelClient(null);
    assert.ok(client, 'the configured provider gives a client');
    const f = await startAssistantFixture(t, { modelClient: () => client });
    const before = await f.count('customers');
    const fingerprintBefore = await f.fingerprint();

    // One sentence, three customers: the whole job in a turn (FLO-12). The model chooses the tool.
    const turn = await f.turn('Add three new customers: Alpha Co (alpha@example.test), Beta Co (beta@example.test) and Gamma Co (gamma@example.test). Draft them all for me to review.');
    assert.equal(turn.status, 200, JSON.stringify(turn.json));
    assert.equal(turn.json.status, 'success', `the turn answered: ${JSON.stringify(turn.json).slice(0, 400)}`);

    // The batch the model proposed became separate review steps, one per item.
    const state = await f.person('GET', `/${f.sandboxId}`);
    assert.equal(state.status, 200, JSON.stringify(state.json));
    const steps = (state.json.steps ?? []) as Array<{ command: string; state: string; input?: Record<string, unknown> }>;
    const created = steps.filter(step => step.command === 'customer.create');
    assert.equal(created.length, 3, `three separate customer.create steps: ${JSON.stringify(steps.map(s => s.command))}`);
    assert.deepEqual(created.map(step => step.state), ['pending', 'pending', 'pending'], 'every step waits for the person');
    const names = created.map(step => String((step.input as { customer?: { name?: string } } | undefined)?.customer?.name ?? '')).sort();
    assert.deepEqual(names, ['Alpha Co', 'Beta Co', 'Gamma Co'], `the model kept the three names: ${JSON.stringify(names)}`);

    // Drafting wrote nothing to the live books: acceptance is the person's.
    assert.equal(await f.count('customers'), before, 'the live books are untouched by a drafted batch');
    assert.deepEqual(await f.fingerprint(), fingerprintBefore, 'no live row changed while drafting');
  });
});
