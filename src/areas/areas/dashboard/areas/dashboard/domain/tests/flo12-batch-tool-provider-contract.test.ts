import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { FunctionCall } from '@google/genai';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { proposeBatchTool, proposeBatchInput } from '../server/services/assistantBatchTool';
import { defaultAssistantTools } from '../server/services/assistantCatalog';
import { toGeminiDeclaration, sandboxRequestForGeminiCall, type GeminiToolDeclaration } from '../../assistant/gemini';
import { z } from 'zod';
import { startAssistantFixture } from './helpers/assistantTurnHarness';

/**
 * FLO-12 acceptance: "real-provider tool compatibility" for the batch tool (`propose_batch`).
 *
 * The live provider round-trip (an actual call to the Gemini API) remains PENDING: CI has no API key.
 * What this suite proves against the real provider contract, without a key:
 *
 *  1. The published `propose_batch` declaration is a valid Gemini `FunctionDeclaration`: the name
 *     matches the provider's function-name rule, the description is present, and the JSON Schema the
 *     provider receives keeps every validation constraint (`toGeminiDeclaration`'s contract: no
 *     translation or discarded constraints). A real Gemini API accepts JSON Schema directly.
 *  2. A real provider `FunctionCall` (`{ name: 'propose_batch', args: { steps } }`, the exact
 *     `@google/genai` shape) is routed by the production `sandboxRequestForGeminiCall` to the atomic
 *     batch endpoint, which drafts the steps and leaves the live books untouched until the person
 *     accepts — through the real SDK types and the real HTTP endpoint.
 *
 * The scripted-model suites prove the draft logic; this suite proves the provider-facing contract and
 * the routing round-trip. The model round-trip itself is verified separately, with an API key.
 */

// The provider's function-name rule (mirrors the gate sandboxRequestForGeminiCall enforces).
const FUNCTION_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

describe('FLO-12 batch tool provider contract (live round-trip pending)', () => {
  test('propose_batch is a valid Gemini FunctionDeclaration with every schema constraint preserved', () => {
    const decl = proposeBatchTool as GeminiToolDeclaration;
    assert.match(decl.name, FUNCTION_NAME, 'the provider accepts this function name');
    assert.ok(decl.description && decl.description.trim(), 'a description is present');
    assert.ok(decl.parametersJsonSchema && typeof decl.parametersJsonSchema === 'object', 'a JSON Schema is present');

    const schema = decl.parametersJsonSchema as Record<string, unknown>;
    // No $schema dialect marker is forwarded (toGeminiDeclaration strips it for the provider).
    assert.equal(schema.$schema, undefined, 'the dialect marker is not sent to the provider');
    assert.deepEqual(schema.additionalProperties, false, 'the batch input is strict');
    assert.deepEqual(schema.required, ['steps']);

    const steps = (schema.properties as Record<string, unknown>).steps as Record<string, unknown>;
    assert.equal(steps.type, 'array');
    assert.equal(steps.minItems, 1, 'an empty batch is refused by the schema');
    assert.equal(steps.maxItems, 50, 'the 50-step cap is in the schema the provider sees');
    const item = steps.items as Record<string, unknown>;
    assert.equal(item.additionalProperties, false, 'each step is strict');
    assert.deepEqual(item.required, ['command', 'input']);
    const command = (item.properties as Record<string, unknown>).command as Record<string, unknown>;
    assert.equal(command.type, 'string');
    assert.equal(command.minLength, 3, 'the 3-char command floor is preserved');
    assert.equal(command.maxLength, 120, 'the 120-char command cap is preserved');

    // The schema the provider sees is exactly the one the server validates with, minus the
    // dialect marker toGeminiDeclaration strips before sending it (Gemini takes JSON Schema directly).
    const stripDialect = (s: Record<string, unknown>) => { const { $schema: _d, ...rest } = s; return rest; };
    assert.deepEqual(decl.parametersJsonSchema, stripDialect(z.toJSONSchema(proposeBatchInput, { io: 'input', unrepresentable: 'any' })));
  });

  test('a single-step proposal declaration is also a valid Gemini FunctionDeclaration', () => {
    const cmd = commandRegistry.get('customer.create')!;
    const decl = toGeminiDeclaration({
      name: 'propose_customer_create',
      description: cmd.describe.sentence,
      schema: z.toJSONSchema(cmd.input, { io: 'input', unrepresentable: 'any' }),
    }) as GeminiToolDeclaration;
    assert.match(decl.name, FUNCTION_NAME);
    assert.ok(decl.description.trim());
    assert.ok(decl.parametersJsonSchema && typeof decl.parametersJsonSchema === 'object');
    // The published tool list contains both the batch and the single-step proposals.
    const published = defaultAssistantTools(commandRegistry.list())[0].functionDeclarations as GeminiToolDeclaration[];
    const names = published.map(t => t.name);
    assert.ok(names.includes('propose_batch'), 'the batch tool is published');
    assert.ok(names.includes('propose_customer_create'), 'the single-step proposal is published');
    assert.ok(names.length <= 25, 'the published list stays within the provider tool limit');
  });

  test('a real provider FunctionCall routes to the atomic batch endpoint and drafts without writing', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set', timeout: 30_000 }, async t => {
    const f = await startAssistantFixture(t);

    // A real provider returns a FunctionCall in the @google/genai shape.
    const providerCall: FunctionCall = { name: 'propose_batch', args: { steps: [
      { command: 'customer.create', input: { customer: { name: 'Alpha Co', email: 'alpha@example.test' } } },
      { command: 'customer.create', input: { customer: { name: 'Beta Co', email: 'beta@example.test' } } },
    ] } };
    // The production routing maps it to the atomic batch endpoint, with the args as the body.
    const routed = sandboxRequestForGeminiCall(f.sandboxId, providerCall);
    assert.equal(routed.method, 'POST');
    assert.equal(routed.path, `/api/v1/sandboxes/${f.sandboxId}/steps/batch`);
    assert.deepEqual(routed.body, providerCall.args);

    const customersBefore = await f.count('customers');
    const batch = await f.assistantCall('POST', routed.path.slice(`/api/v1/sandboxes/${f.sandboxId}`.length), routed.body);
    assert.equal(batch.status, 201, JSON.stringify(batch.json));
    const steps = batch.json.steps as Array<{ state: string; command: string }>;
    assert.deepEqual(steps.map(s => s.state), ['pending', 'pending']);
    assert.deepEqual(steps.map(s => s.command), ['customer.create', 'customer.create']);
    // The live books are untouched until the person accepts.
    assert.equal(await f.count('customers'), customersBefore, 'drafting a batch writes nothing to the live books');

    // The person accepts the batch; only the drafted steps commit.
    const revision = String(batch.json.revision ?? '');
    assert.ok(revision);
    const accepted = await f.person('POST', `/${f.sandboxId}/accept`, { revision });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
    assert.equal(accepted.json.outcome, 'accepted');
    assert.equal(await f.count('customers'), customersBefore + 2, 'accepting the batch commits both drafted customers');
  });
});
