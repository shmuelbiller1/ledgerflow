/**
 * Section C: one authorized service boundary. Discovery, invocation, batch, manual edit and replay
 * must agree on the allowed operations, narrowed schemas and risk overrides; the Flo turn and a test
 * client must get the same figures and evidence; and removing permission must block every path,
 * including a warm cache entry.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Firestore } from '../server/db/firestore';
import { stepCommand, stepCommandNames, stepRisk, findAssistantCommands, parseAgentStepInput, executeAgentRead } from '../server/services/agentOperations';
import { ReadCache, memoryToolCache, type CacheScope } from '../server/services/assistantReadCache';
import { cleanupHost, startAssistantFixture, scriptedModel, type AssistantFixture, type ScriptedModel } from './helpers/assistantTurnHarness';

const hasDb = Boolean(process.env.LF_TEST_DATABASE_URL);

const cacheScope = {
  workspaceId: 'w', sandboxId: 's', client: 'http', principalId: 'u',
  effectivePolicy: 'sandbox:owner:owner', sourceScope: 'books',
};

describe('Section C: one operation catalog for discovery, batch, edit and replay', () => {
  it('every discovered operation carries the same declaration, narrowed schema and risk', () => {
    const commands = stepCommandNames().map(stepCommand);
    assert.ok(commands.length > 100);
    for (const command of commands) {
      const found = findAssistantCommands(commands, command.name.replace('.', ' '), 8).find(hit => hit.command === command.name);
      assert.ok(found, `${command.name} is discoverable`);
      assert.equal(found.tool.name, `propose_${command.name.replaceAll('.', '_')}`);
      assert.equal(found.tool.description?.includes(command.describe.sentence), true);
    }
    // Narrowed schemas come from the same operation definition that batch/edit/replay parse.
    const settings = stepCommand('workspace.settings');
    assert.equal(settings.input.safeParse({ invoiceApproval: {} }).success, false);
    assert.equal(settings.input.safeParse({ name: 'Name', paymentTermDays: [30, 45] }).success, true);
    assert.throws(() => parseAgentStepInput(settings, { currency: 'EUR' }, 'w'), { code: 'SANDBOX_COMMAND_UNAVAILABLE' });
    assert.doesNotThrow(() => parseAgentStepInput(settings, { name: 'Name' }, 'w'));
    const node = stepCommand('workspace.dimensionnode');
    assert.equal(node.input.safeParse({ node: { id: 'x', dimensionId: 'property', description: 'X' } }).success, false);
    assert.equal(node.input.safeParse({ createOnly: true, node: { id: 'x', dimensionId: 'property', description: 'X' } }).success, true);
    // Risk overrides are sandbox-only and visible through the same catalog.
    assert.equal(stepRisk('workspace.openingbalances'), 'high');
    assert.equal(stepRisk('period.close'), 'high');
    assert.equal(stepRisk('workspace.settings'), 'normal');
    const opening = findAssistantCommands(commands, 'opening balances', 5).find(hit => hit.command === 'workspace.openingbalances');
    assert.match(opening?.tool.description ?? '', /High risk/);
  });

  it('cache keys partition by every caller dimension and never reuse an incomplete partition', async () => {
    const key = (scope: CacheScope, version = 'v', args: Record<string, unknown> = { q: 1 }) =>
      ReadCache.key(scope, version, 'run_report', args, '2026-12-22');
    const base = key(cacheScope);
    assert.notEqual(base, key({ ...cacheScope, client: 'assistant-turn' }));
    assert.notEqual(base, key({ ...cacheScope, workspaceId: 'w2' }));
    assert.notEqual(base, key({ ...cacheScope, principalId: 'other' }));
    assert.notEqual(base, key({ ...cacheScope, effectivePolicy: 'sandbox:viewer:viewer' }));
    assert.notEqual(base, key({ ...cacheScope, sourceScope: 'world:a' }));
    assert.notEqual(base, key(cacheScope, 'v2'));
    assert.notEqual(base, key(cacheScope, 'v', { q: 2 }));
    assert.notEqual(base, key({ ...cacheScope, worldScope: 'world-a' }));

    const shared = new ReadCache();
    const partial = { workspaceId: 'w', sandboxId: 's' };
    let runs = 0;
    const incomplete = memoryToolCache(partial, shared);
    await incomplete.read('search_records', { text: 'x' }, async () => ({ value: ++runs }));
    await incomplete.read('search_records', { text: 'x' }, async () => ({ value: ++runs }));
    assert.equal(runs, 2, 'a missing partition value prevents reuse');
    const complete = memoryToolCache(cacheScope, shared);
    await complete.read('search_records', { text: 'x' }, async () => ({ value: 'first' }));
    const hit = await complete.read('search_records', { text: 'x' }, async () => ({ value: 'second' }));
    assert.deepEqual(hit, { value: 'first', hit: true });
    assert.equal(shared.get(ReadCache.key(cacheScope, 'fixture', 'search_records', { text: 'x' }, 'fixture'), partial), undefined);
  });

  it('reauthorizes every cache hit and refuses a cached result after permission is removed', async () => {
    let allowed = true;
    let runs = 0;
    const cache = memoryToolCache(cacheScope, new ReadCache(), 'fixture', () => allowed);
    const read = () => cache.read('search_records', { text: 'secret' }, async () => ({ value: ++runs === 1 ? 'allowed result' : 'new result' }));
    assert.deepEqual(await read(), { value: 'allowed result', hit: false });
    assert.deepEqual(await read(), { value: 'allowed result', hit: true });
    allowed = false;
    await assert.rejects(read, /FORBIDDEN/);
    assert.equal(runs, 1, 'the cached entry is refused, not recomputed or returned');
  });

  it('refuses a read when the live workspace row cannot be checked', async () => {
    const caller = { user: { uid: 'u' }, workspaceId: 'w', workspace: { uid: 'u' }, policy: 'sandbox' as const };
    const handle = { live: {} as Firestore, books: {} as Firestore, workspaceId: 'w', sandboxId: 's' };
    await assert.rejects(executeAgentRead(caller, handle, 'calculate', { expression: '1 + 1' }),
      { code: 'AUTHORIZATION_UNAVAILABLE' });
  });

  it('applies a world limit added after the request read its workspace', async () => {
    const live = { collection: () => ({ doc: () => ({ get: async () => ({ data: () => ({ uid: 'u', assistantWorldScope: 'world-a' }) }) }) }) } as unknown as Firestore;
    const caller = { user: { uid: 'u' }, workspaceId: 'w', workspace: { uid: 'u' }, policy: 'sandbox' as const };
    const handle = { live, books: {} as Firestore, workspaceId: 'w', sandboxId: 's' };
    await assert.rejects(executeAgentRead(caller, handle, 'ask_books', { question: 'Sales in October 2026' }),
      { code: 'ASSISTANT_WORLD_SCOPE' });
  });
});

describe('Section C: proof over real PostgreSQL', { skip: !hasDb && 'needs LF_TEST_DATABASE_URL', timeout: 120_000 }, () => {
  let host: ReturnType<typeof cleanupHost>;
  let model: ScriptedModel;
  let f: AssistantFixture;

  before(async () => {
    host = cleanupHost();
    model = scriptedModel(number => {
      if (number === 1) return { functionCalls: [{ name: 'ask_books', args: { question: 'Sales in October 2026' } }] };
      return { text: 'The figure is 125.00 USD.' };
    });
    f = await startAssistantFixture(host, { modelClient: () => model.client });
    const now = new Date().toISOString();
    await f.live.doc(`chartAccounts/${f.workspaceId}-obe`).create({
      id: `${f.workspaceId}-obe`, workspaceId: f.workspaceId, name: 'Opening Balance Equity', type: 'equity', category: 'Equity', createdAt: now,
    });
    await f.live.doc(`transactions/${f.workspaceId}-c-sale`).create({
      id: `${f.workspaceId}-c-sale`, workspaceId: f.workspaceId, uid: f.owner, date: '2026-10-15', status: 'posted',
      totalAmountCents: 12_500, currency: 'USD',
      lines: [{ accountId: f.salesId, amountCents: -12_500 }, { accountId: f.arId, amountCents: 12_500 }],
      createdAt: now,
    });
  });

  after(async () => { await host?.run(); });

  it('discovery, invocation, batch, manual edit and replay agree, including narrowed fields and risk overrides', async () => {
    const commands = await f.person('GET', `/${f.sandboxId}/commands`);
    assert.equal(commands.status, 200, JSON.stringify(commands.json));
    const names = (commands.json.commands as Array<{ name: string; risk: string }>);
    assert.ok(names.some(c => c.name === 'workspace.settings' && c.risk === 'normal'));
    assert.ok(names.some(c => c.name === 'workspace.openingbalances' && c.risk === 'high'));

    const found = await f.person('POST', `/${f.sandboxId}/tools/find_command`, { words: 'workspace settings' });
    assert.equal(found.status, 200, JSON.stringify(found.json));
    const match = (found.json.matches as Array<{ command: string; tool: { name: string; description: string; parametersJsonSchema?: { properties?: Record<string, unknown> } } }>)
      .find(m => m.command === 'workspace.settings');
    assert.ok(match, 'workspace.settings is discoverable');
    assert.equal(match.tool.name, 'propose_workspace_settings');
    const props = Object.keys(match.tool.parametersJsonSchema?.properties ?? {});
    assert.ok(props.includes('name') && props.includes('paymentTermDays') && props.includes('moneyDisplay'));
    assert.ok(!props.includes('invoiceApproval') && !props.includes('currency'));

    // Batch and manual edit enforce the same narrowed schema as discovery.
    const badBatch = await f.person('POST', `/${f.sandboxId}/steps/batch`, { steps: [
      { command: 'workspace.settings', input: { name: 'X', currency: 'EUR' } },
    ] });
    assert.equal(badBatch.status, 409, JSON.stringify(badBatch.json));
    assert.equal(badBatch.json.code, 'SANDBOX_COMMAND_UNAVAILABLE');

    const added = await f.person('POST', `/${f.sandboxId}/steps`, { command: 'workspace.settings', input: { name: 'Proposed' } });
    assert.equal(added.status, 201, JSON.stringify(added.json));
    const step = (added.json.steps as Array<{ id: string }>).at(-1)!;
    const revision = String(added.json.revision);
    const badEdit = await f.person('PUT', `/${f.sandboxId}/steps/${step.id}`, { input: { name: 'X', currency: 'EUR' }, revision });
    assert.equal(badEdit.status, 409, JSON.stringify(badEdit.json));
    assert.equal(badEdit.json.code, 'SANDBOX_COMMAND_UNAVAILABLE');
    const goodEdit = await f.person('PUT', `/${f.sandboxId}/steps/${step.id}`, { input: { name: 'Edited' }, revision });
    assert.equal(goodEdit.status, 200, JSON.stringify(goodEdit.json));
    const accepted = await f.person('POST', `/${f.sandboxId}/accept`, { stepIds: [step.id], confirmRechecked: [step.id], revision: goodEdit.json.revision });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
    assert.deepEqual(accepted.json.accepted, [step.id]);

    // High-risk override is visible at discovery and enforced at the accept/replay gate.
    const discovery = await f.person('POST', `/${f.sandboxId}/tools/find_command`, { words: 'opening balances' });
    assert.match(JSON.stringify(discovery.json), /High risk/);
    const opening = await f.person('POST', `/${f.sandboxId}/steps`, { command: 'workspace.openingbalances', input: {
      date: '2026-01-01', balances: [{ accountId: f.bankId, amountCents: 1000 }],
    } });
    assert.equal(opening.status, 201, JSON.stringify(opening.json));
    const openingStep = (opening.json.steps as Array<{ id: string }>).at(-1)!;
    const needsConfirm = await f.person('POST', `/${f.sandboxId}/accept`, { stepIds: [openingStep.id], revision: opening.json.revision });
    assert.equal(needsConfirm.status, 409, JSON.stringify(needsConfirm.json));
    assert.equal(needsConfirm.json.code, 'SANDBOX_HIGH_RISK_CONFIRM');
  });

  it('the same permitted question through Flo and a test client gives the same scoped figures and evidence', async () => {
    const testClient = await f.person('POST', `/${f.sandboxId}/tools/ask_books`, { question: 'Sales in October 2026' });
    assert.equal(testClient.status, 200, JSON.stringify(testClient.json));
    const clientBody = testClient.json as { question: string; reading: unknown; answer: { answerCents: number; lines?: unknown[] } | null };
    assert.equal(clientBody.answer?.answerCents, 12_500);
    assert.deepEqual((clientBody.reading as { understood: { accounts: string[] } }).understood.accounts, ['Sales']);

    model.requests.length = 0;
    const flo = await f.turn('Please summarize sales in October 2026');
    assert.equal(flo.status, 200, JSON.stringify(flo.json));
    assert.equal(flo.json.status, 'success');
    // The model receives the same scoped figure and reading/evidence the test client got.
    type Content = { parts: Array<{ functionResponse?: { name: string; response: { result?: Record<string, unknown> } } }> };
    const toolResult = ((model.requests[1]?.contents ?? []) as Content[])
      .flatMap(content => content.parts)
      .find(part => part.functionResponse?.name === 'ask_books')?.functionResponse?.response.result;
    assert.ok(toolResult, 'Flo called the same ask_books operation');
    assert.equal(toolResult.question, clientBody.question);
    assert.equal((toolResult.answer as { answerCents?: number } | null)?.answerCents, clientBody.answer?.answerCents);
    assert.deepEqual(toolResult.reading, clientBody.reading, 'same scope evidence (accounts, period and label)');
    assert.match(String(flo.json.answer), /125\.00 USD/);
  });

  it('removing permission blocks discovery, execution, results, record links and warm cached results at once', async () => {
    const opened = await f.call('POST', `/api/v1/workspaces/${f.workspaceId}/sandboxes`, undefined, { 'x-test-uid': f.teammate });
    assert.equal(opened.status, 201, JSON.stringify(opened.json));
    const sandboxId = (opened.json.sandbox as { id: string }).id;
    const person = (method: string, path: string, body?: unknown) =>
      f.call(method, `/api/v1/workspaces/${f.workspaceId}/sandboxes${path}`, body, { 'x-test-uid': f.teammate });

    // Warm the read cache and prove a cache hit works while permission exists.
    const ask = { question: 'Sales in October 2026' };
    const first = await person('POST', `/${sandboxId}/tools/ask_books`, ask);
    assert.equal(first.status, 200, JSON.stringify(first.json));
    const second = await person('POST', `/${sandboxId}/tools/ask_books`, ask);
    assert.equal(second.status, 200, JSON.stringify(second.json));
    assert.equal(second.headers['x-assistant-cache'], 'hit');
    const found = await person('POST', `/${sandboxId}/tools/search_records`, { text: `INV-${f.tag}`, collections: ['invoices'] });
    assert.equal(found.status, 200, JSON.stringify(found.json));
    assert.ok((found.json.matches as Array<{ id: string }>).some(m => m.id === f.invoiceId), 'record links are available');

    const workspace = (await f.live.collection('workspaces').doc(f.workspaceId).get()).data()!;
    const { executeAgentRead } = await import('../server/services/agentOperations');
    const oldCaller = { user: { uid: f.teammate }, workspaceId: f.workspaceId, workspace, policy: 'sandbox' as const };
    const handle = { live: f.live, books: f.live.forSandbox(sandboxId), workspaceId: f.workspaceId, sandboxId };
    const directBefore = await executeAgentRead(oldCaller, handle, 'ask_books', ask);
    assert.equal(directBefore.status, 200);

    // Remove the teammate's membership.
    await f.live.collection('workspaces').doc(f.workspaceId).set({
      ...workspace,
      members: (workspace.members as string[]).filter(uid => uid !== f.teammate),
      roles: Object.fromEntries(Object.entries((workspace.roles as Record<string, string> | undefined) ?? {}).filter(([uid]) => uid !== f.teammate)),
    });

    const discovery = await person('GET', `/${sandboxId}/tools`);
    assert.ok([403, 404].includes(discovery.status), JSON.stringify(discovery.json));
    const commands = await person('GET', `/${sandboxId}/commands`);
    assert.ok([403, 404].includes(commands.status), JSON.stringify(commands.json));
    const execution = await person('POST', `/${sandboxId}/tools/ask_books`, ask);
    assert.ok([403, 404].includes(execution.status), JSON.stringify(execution.json));
    const results = await person('POST', `/${sandboxId}/tools/search_records`, { text: `INV-${f.tag}`, collections: ['invoices'] });
    assert.ok([403, 404].includes(results.status), JSON.stringify(results.json));
    const draft = await person('POST', `/${sandboxId}/steps`, { command: 'workspace.settings', input: { name: 'Denied' } });
    assert.ok([403, 404].includes(draft.status), JSON.stringify(draft.json));
    const flo = await f.turn('Please summarize sales in October 2026', f.teammate);
    assert.ok([403, 404].includes(flo.status), JSON.stringify(flo.json));

    // A warm cached entry must not survive the permission removal.
    await assert.rejects(executeAgentRead(oldCaller, handle, 'ask_books', ask), /FORBIDDEN|not a member/i);
  });
});
