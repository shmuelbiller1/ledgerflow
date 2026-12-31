/** Saving an accepted setup plan: every command it sends is one the server accepts, and a second try doubles nothing. */
import './helpers/dom';
import test, { beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { applySetupPlan } from '../lib/setupPlanApply';
import { setupPlanSchema } from '../lib/setupPlan';
import { useAuthStore } from '../stores/useAuthStore';
import type { Workspace } from '../types';
import { autoRuleCreateInput } from '../server/commands/autoRules';
import { dimensionAxesInput, dimensionNodesInput } from '../server/commands/dimensions';
import { workspaceApplyTemplateInput } from '../server/commands/workspaceAdmin';
import { sanitizeTemplateAccount } from '../server/services/templateService';

const plan = setupPlanSchema.parse({
  business: { name: 'Fern & Co', currency: 'EUR', fiscalYearStartMonth: 4 },
  labels: [
    { id: 'world', name: 'Company', role: 'self-balancing', values: [{ code: 'FERN', name: 'Fern GmbH' }, { code: 'OAK', name: 'Oak GmbH' }] },
    { id: 'project', name: 'Job', role: 'informational', onlyWhereUsed: true, requiredOn: ['4000'], values: [{ code: 'P1-A', name: 'Phase A', parent: 'P1' }, { code: 'P1', name: 'Mill road', aliases: ['MILLRD'] }] }],
  accounts: [{ code: '1100', name: 'Customers', type: 'asset', kind: 'receivable' }, { code: '4000', name: 'Sales', type: 'revenue' }, { code: '5000', name: 'Materials', type: 'expense', kind: 'direct-cost' }],
  oldAccounts: [], owners: [], whatGoesWhere: [], questions: [],
  rules: [{ contains: 'TIMBER', account: '5000' }, { contains: 'TIMBER MILLRD', account: '5000', labels: { project: 'P1' } }, { contains: 'GONE', account: '9' }],
});

describe('saving a setup plan', () => {
  let accounts: Array<Record<string, unknown>>, nodes: Array<Record<string, unknown>>, workspace: Record<string, unknown>;
  let sent: Array<{ command: string; input: Record<string, unknown>; key: string | null }>;
  beforeEach(() => {
    accounts = [{ id: 'old', workspaceId: 'w1', name: 'Old', code: '1100', type: 'asset' }, { id: 'sys', workspaceId: 'w1', name: 'Rounding', code: '5000', type: 'expense', isSystem: true }];
    nodes = []; sent = []; workspace = { id: 'w1', uid: 'u1', name: 'New books', currency: 'USD' };
    useAuthStore.setState({ user: { uid: 'u1', getIdToken: async () => 'token' } as never, isGuest: false, currentWorkspaceId: 'w1', workspaces: [workspace as unknown as Workspace] });
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const address = decodeURIComponent(String(url)), json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      if (address.includes('/rest/v1/')) {
        const table = /rest\/v1\/(\w+)/.exec(address)?.[1];
        const rows = table === 'chartAccounts' ? accounts : table === 'dimensionNodes' ? nodes : table === 'workspaces' ? [workspace] : [];
        const body = rows.map(data => ({ id: data.id, data }));
        return json(/object/.test(new Headers(init?.headers).get('accept') ?? '') ? body[0] ?? null : body);
      }
      const { input } = JSON.parse(String(init?.body)) as { input: Record<string, unknown> };
      const command = /commands\/([\w.]+)/.exec(address)?.[1] ?? address;
      sent.push({ command, input, key: new Headers(init?.headers).get('Idempotency-Key') });
      if (command === 'workspace.applytemplate') accounts = [accounts[1], ...workspaceApplyTemplateInput.parse(input).accounts!.map((a, i) => ({ ...sanitizeTemplateAccount(a), id: `acc${i}`, workspaceId: 'w1' }))];
      if (command === 'workspace.dimensionnodes') nodes.push(...dimensionNodesInput.parse(input).nodes.map(n => ({ ...n, workspaceId: 'w1' })));
      if (command === 'workspace.dimensionaxes') workspace = { ...workspace, ...dimensionAxesInput.parse(input) };
      if (command === 'autorule.create') autoRuleCreateInput.parse(input);
      return json({ status: 'success', data: {} });
    }) as typeof fetch;
  });

  test('accounts first, then labels, values, rules and settings, each naming what was really saved', async () => {
    const done = await applySetupPlan('w1', plan, 'USD');
    assert.deepEqual(done, { accounts: 3, labels: 2, values: 4, rules: 2, notSaved: 1 });
    assert.deepEqual(sent.map(s => s.command), ['workspace.applytemplate', 'workspace.dimensionaxes', 'workspace.dimensionnodes', 'autorule.create', 'autorule.create', 'workspace.settings']);
    const id = (name: string) => accounts.find(a => a.name === name)!.id;
    assert.equal(accounts.find(a => a.name === 'Materials')!.code, '5001', 'the system account keeps its number');
    const axes = workspace.dimensions as Array<Record<string, unknown>>;
    assert.deepEqual(axes.find(d => d.id === 'project')!.requiredOn, { accountIds: [id('Sales')], since: '' });
    assert.equal(axes.find(d => d.id === 'world')!.isWorld, true);
    assert.deepEqual(nodes.filter(n => n.dimensionId === 'project').map(n => [n.id, n.parentId]), [['P1', undefined], ['P1-A', 'P1']]);
    const rules = sent.filter(s => s.command === 'autorule.create').map(s => s.input.rule as { name: string; priority: number; action: Record<string, unknown> });
    assert.deepEqual(rules.map(r => [r.name, r.priority]), [['TIMBER MILLRD', 1], ['TIMBER', 2]], 'the more exact text is tried first');
    assert.deepEqual(rules[0].action, { type: 'categorize', targetAccountId: id('Materials'), targetDimensions: { project: 'P1' } });
    assert.deepEqual(sent.at(-1)!.input, { name: 'Fern & Co', currency: 'EUR', fiscalYearStartMonth: 4, fiscalYearStartDay: 1 });
  });
  test('a second try keeps the accounts and values, and repeats a rule under the same operation', async () => {
    await applySetupPlan('w1', plan, 'USD');
    const first = sent; sent = [];
    await applySetupPlan('w1', plan, 'USD');
    assert.equal(sent.some(s => s.command === 'workspace.applytemplate' || s.command === 'workspace.dimensionnodes'), false);
    const keys = (list: typeof sent) => list.filter(s => s.command === 'autorule.create').map(s => s.key);
    assert.deepEqual(keys(sent), keys(first)); assert.ok(keys(sent).every(Boolean));
  });
});
