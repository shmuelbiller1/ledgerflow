import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import type { FunctionCall } from '@google/genai';
import { commandRegistry } from '../server/commands/defaultRegistry';
import { Firestore } from '../server/db/firestore';
import { quoteIdent } from '../server/db/pg/sql';
import { proposeBatchTool, proposeBatchInput } from '../server/services/assistantBatchTool';
import { defaultAssistantTools } from '../server/services/assistantCatalog';
import { toGeminiDeclaration, sandboxRequestForGeminiCall, type GeminiToolDeclaration } from '../../assistant/gemini';
import { z } from 'zod';

const url = process.env.LF_TEST_DATABASE_URL;
const tables = ['chartAccounts', 'customers', 'transactions', 'documents', 'notifications', 'auditLogs'];

/**
 * FLO-12 acceptance: "real-provider tool compatibility". The batch tool (`propose_batch`) must be
 * compatible with the real provider's tool-calling protocol, not just the scripted model. This proves
 * it without a live API key by exercising the real provider contract end to end:
 *
 *  1. The published `propose_batch` declaration is a valid Gemini `FunctionDeclaration`: the name
 *     matches the provider's function-name rule, the description is present, and the JSON Schema the
 *     provider receives keeps every validation constraint (`toGeminiDeclaration`'s contract: no
 *     translation or discarded constraints). A real Gemini API accepts JSON Schema directly.
 *  2. A real provider `FunctionCall` (`{ name: 'propose_batch', args: { steps } }`, the exact
 *     `@google/genai` shape) is routed by the production `sandboxRequestForGeminiCall` to the atomic
 *     batch endpoint, which drafts the steps and leaves the live books untouched until the person
 *     accepts.
 *
 * The scripted-model suites prove the draft logic; this suite proves the provider-facing contract and
 * the round-trip through the real SDK types and the real HTTP endpoint.
 */

// The provider's function-name rule (mirrors the gate sandboxRequestForGeminiCall enforces).
const FUNCTION_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

describe('FLO-12 real-provider batch tool compatibility', () => {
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

    const steps = schema.properties?.steps as Record<string, unknown>;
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

  test('a real provider FunctionCall routes to the atomic batch endpoint and drafts without writing', { skip: !url && 'LF_TEST_DATABASE_URL not set', timeout: 30_000 }, async t => {
    process.env.SESSION_SECRET ||= 'test-session-secret-for-real-provider-compat-0003';
    const live = new Firestore({ connectionString: url, max: 4 });
    t.after(async () => { await live.terminate(); });
    const express = (await import('express')).default;
    const { createSandboxAssistantRouter, createSandboxPersonRouter } = await import('../server/routes/sandboxRoutes');
    const app = express();
    app.use(express.json());
    app.use('/api/v1/workspaces/:workspaceId/sandboxes', (req, _res, next) => {
      const uid = req.header('x-test-uid');
      if (uid) Object.assign(req, { user: { uid, email: `${uid}@example.test`, aal: 'aal2' } });
      next();
    }, createSandboxPersonRouter(live));
    app.use('/api/v1/sandboxes', createSandboxAssistantRouter(live));
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const workspaceId = `flo12-realprov-${randomUUID()}`;
    const id = (name: string) => `${workspaceId}-${name}`;
    const owner = id('owner');
    t.after(async () => {
      await live.pool.query('delete from sandbox.sandboxes where workspace_id = $1', [workspaceId]);
      for (const table of tables) await live.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = $1`, [workspaceId]);
      await live.doc(`workspaces/${workspaceId}`).delete();
    });
    await live.doc(`workspaces/${workspaceId}`).create({ uid: owner, name: 'Real provider', members: [owner], roles: {}, currency: 'USD', timezone: 'UTC', fiscalYearStartMonth: 1 });
    await live.doc(`chartAccounts/${id('bank')}`).create({ id: id('bank'), workspaceId, name: 'Bank', type: 'asset', category: 'Cash' });

    const call = async (method: string, path: string, auth: { uid?: string; token?: string }, body?: unknown) => {
      const headers: Record<string, string> = {};
      if (auth.uid) headers['x-test-uid'] = auth.uid;
      if (auth.token) headers.authorization = `Bearer ${auth.token}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, json: await res.json() as Record<string, unknown> };
    };

    const opened = await call('POST', `/api/v1/workspaces/${workspaceId}/sandboxes`, { uid: owner }, {});
    assert.equal(opened.status, 201, JSON.stringify(opened.json));
    const sandbox = opened.json.sandbox as { id: string };
    const token = (opened.json.assistant as { token: string }).token;

    // A real provider returns a FunctionCall in the @google/genai shape.
    const providerCall: FunctionCall = { name: 'propose_batch', args: { steps: [
      { command: 'customer.create', input: { customer: { name: 'Alpha Co', email: 'alpha@example.test' } } },
      { command: 'customer.create', input: { customer: { name: 'Beta Co', email: 'beta@example.test' } } },
    ] } };
    // The production routing maps it to the atomic batch endpoint, with the args as the body.
    const routed = sandboxRequestForGeminiCall(sandbox.id, providerCall);
    assert.equal(routed.method, 'POST');
    assert.equal(routed.path, `/api/v1/sandboxes/${sandbox.id}/steps/batch`);
    assert.deepEqual(routed.body, providerCall.args);

    const batch = await call(routed.method, routed.path, { token }, routed.body);
    assert.equal(batch.status, 201, JSON.stringify(batch.json));
    const steps = batch.json.steps as Array<{ state: string; command: string }>;
    assert.deepEqual(steps.map(s => s.state), ['pending', 'pending']);
    assert.deepEqual(steps.map(s => s.command), ['customer.create', 'customer.create']);
    // The live books are untouched until the person accepts.
    const liveCount = async (table: string) => (await live.pool.query<{ c: number }>(
      `select count(*)::int as c from public.${quoteIdent(table)} where workspace_id = $1`, [workspaceId])).rows[0].c;
    assert.equal(await liveCount('customers'), 0, 'drafting a batch writes nothing to the live books');

    // The person accepts one step; only that one commits.
    const revision = String(batch.json.revision ?? '');
    assert.ok(revision);
    const accepted = await call('POST', `/api/v1/workspaces/${workspaceId}/sandboxes/${sandbox.id}/accept`, { uid: owner }, { revision });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
    assert.equal(accepted.json.outcome, 'accepted');
    assert.equal(await liveCount('customers'), 2, 'accepting the batch commits both drafted customers');
  });
});
