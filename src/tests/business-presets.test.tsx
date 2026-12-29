import './helpers/dom';
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BUSINESS_PRESETS, LABEL_CHOICES, presetDimensions, suggestedLabels } from '../lib/businessPresets';
import { mergedTemplateAccounts } from '../lib/templateMerge';
import { BUSINESS_TEMPLATES } from '../lib/businessTemplates';
import { labelRole } from '../lib/labelRoles';
import { stubFetchWithBodies } from './helpers/dom';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { makeChartAccount } from './fixtures';
import OpeningBalancesSetup from '../components/onboarding/OpeningBalancesSetup';
import SetupWizard from '../components/onboarding/SetupWizard';
import Dashboard from '../components/Dashboard';

beforeEach(() => {
  stubFetchWithBodies(200, {});
  setComponentWorkspace('owner');
  useLedgerStore.setState({ accounts: [], transactions: [], dimensionNodes: [] });
  markComponentCollectionsLoaded('accounts', 'transactions');
  useDataNeedsStore.setState({ loadedWorkspaceId: 'component-workspace' });
});
afterEach(() => cleanup());

for (const preset of BUSINESS_PRESETS) {
  test(`${preset.name} selects its existing chart and label preset without posting figures`, async () => {
    const calls = stubFetchWithBodies(200, { status: 'success' });
    render(<SetupWizard onStarted={() => {}} onDone={() => {}} />);
    fireEvent.click(screen.getByLabelText(preset.name, { exact: true }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });
    // the business step is two commands now: the settings it changes, and the label preset it chooses
    const settingsWrite = calls.find(c => c.url.includes('/commands/workspace.settings'))!.body as { input: Record<string, unknown> };
    assert.equal(settingsWrite.input.businessType, preset.id);
    assert.equal('dimensions' in settingsWrite.input, false, 'the axes are not a setting');
    assert.deepEqual(settingsWrite.input.businessTypes, [preset.id]);
    const axesWrite = calls.find(c => c.url.includes('/commands/workspace.dimensionaxes'))?.body as { input: { dimensions: typeof preset.labels } } | undefined;
    assert.equal(Boolean(axesWrite), preset.labels.length > 0, 'a kind that suggests no labels writes none');
    const stored = axesWrite?.input.dimensions || [];
    for (const dimension of preset.labels) assert.deepEqual(stored.find(d => d.id === dimension.id), dimension);
    assert.ok((screen.getByLabelText(BUSINESS_TEMPLATES[preset.id].name) as HTMLInputElement).checked);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });
    assert.deepEqual(calls.find(c => c.url.endsWith('/apply-template'))?.body, { templateId: preset.id });
    assert.ok(calls.some(c => c.url.endsWith('/setup-complete')));
    assert.ok(!calls.some(c => c.url.endsWith('/opening-balances')));
    assert.ok(screen.getByRole('heading', { name: 'Connect your own AI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    assert.ok(screen.getByRole('heading', { name: 'Your books are set up' }));
  });
}

interface AxesInput { dimensions: Array<{ id: string; name: string; role?: string; isWorld?: boolean }> }
const inputOf = <T,>(calls: Array<{ url: string; body?: unknown }>, command: string) =>
  calls.filter(c => c.url.includes(`/commands/${command}`)).map(c => (c.body as { input: T }).input);
const next = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });

test('a business that does several things ticks them all and gets one chart with every account', async () => {
  const calls = stubFetchWithBodies(200, { status: 'success' });
  render(<SetupWizard onStarted={() => {}} onDone={() => {}} />);
  fireEvent.click(screen.getByLabelText('Restaurant or café'));
  fireEvent.click(screen.getByLabelText('Shop'));
  fireEvent.click(screen.getByLabelText('Transport and delivery'));
  await next();

  const settings = inputOf<{ businessType: string; businessTypes: string[] }>(calls, 'workspace.settings')[0];
  assert.deepEqual([settings.businessType, settings.businessTypes], ['hospitality', ['hospitality', 'retail', 'logistics']]);
  assert.deepEqual(inputOf<AxesInput>(calls, 'workspace.dimensionaxes')[0].dimensions.map(d => d.id), ['location', 'vehicle']);
  const modules = calls.find(c => c.url.endsWith('/modules'))!.body as { modules: Record<string, boolean> };
  assert.deepEqual(['inventory', 'purchase-orders', 'fixed-assets', 'petty-cash', 'payroll'].map(id => modules.modules[id]), [true, true, true, true, false]);

  for (const id of ['hospitality', 'retail', 'logistics']) assert.ok((screen.getByLabelText(BUSINESS_TEMPLATES[id].name) as HTMLInputElement).checked);
  await next();
  assert.deepEqual(calls.find(c => c.url.endsWith('/apply-template'))?.body, { templateIds: ['hospitality', 'retail', 'logistics'] });
});

test('any label goes with any business: several companies, an own label, names, and no balance sheet that was not asked for', async () => {
  const calls = stubFetchWithBodies(200, { status: 'success' });
  render(<SetupWizard onStarted={() => {}} onDone={() => {}} />);
  const labels = within(screen.getByRole('group', { name: 'What do you want separate numbers for?' }));
  fireEvent.click(screen.getByLabelText('Services'));
  // the kind only suggests: Client goes, Company and Brand come
  fireEvent.click(labels.getByLabelText('Client'));
  fireEvent.click(labels.getByLabelText('Company'));
  fireEvent.click(labels.getByLabelText('Brand'));
  fireEvent.click(labels.getByLabelText('Brand: each needs its own balance sheet'));
  fireEvent.change(labels.getByLabelText('Something of your own'), { target: { value: 'Truck team' } });
  fireEvent.click(labels.getByRole('button', { name: 'Add' }));
  fireEvent.change(labels.getByLabelText('Company: names (optional)'), { target: { value: 'Blue Bakery, North Print , blue bakery' } });
  // another kind of business later does not undo what was picked by hand
  fireEvent.click(screen.getByLabelText('Freelancer'));
  assert.equal((labels.getByLabelText('Client') as HTMLInputElement).checked, false);
  await next();

  const { dimensions } = inputOf<AxesInput>(calls, 'workspace.dimensionaxes')[0];
  const by = (id: string) => dimensions.find(d => d.id === id);
  assert.deepEqual([by('world')?.isWorld, by('world')?.role, by('brand')?.role, by('project')?.role], [true, 'self-balancing', 'self-balancing', undefined]);
  assert.equal(by('client'), undefined);
  assert.equal(by('truck_team')?.name, 'Truck team');
  const nodes = inputOf<{ node: { dimensionId: string; description: string }; createOnly: boolean }>(calls, 'workspace.dimensionnode');
  assert.deepEqual(nodes.map(n => [n.node.dimensionId, n.node.description, n.createOnly]), [['world', 'Blue Bakery', true], ['world', 'North Print', true]]);
  assert.doesNotMatch(JSON.stringify(calls), /taxProfiles|taxRegistration|vatNumber|legalForm/, 'nothing legal or about tax is made up');
});

test('names typed for one company never reach the books opened while they are being saved', async () => {
  const calls = stubFetchWithBodies(200, { status: 'success' });
  render(<SetupWizard onStarted={() => {}} onDone={() => {}} />);
  fireEvent.click(screen.getByLabelText('Shop'));
  fireEvent.change(screen.getByLabelText('Location: names (optional)'), { target: { value: 'North, South' } });
  const saving = next();
  useAuthStore.setState({ currentWorkspaceId: 'other-books' });
  await saving;
  assert.deepEqual(inputOf(calls, 'workspace.dimensionnode'), []);
  assert.deepEqual(calls.filter(c => JSON.stringify(c).includes('other-books')), []);
});

test('one chart from several lists keeps every account, gives each its own number and makes no second bank, customer or vendor balance', () => {
  for (const ids of [['retail', 'service'], ['hospitality', 'logistics', 'nonprofit'], Object.keys(BUSINESS_TEMPLATES)]) {
    const merged = mergedTemplateAccounts(ids);
    const codes = merged.map(a => a.code);
    assert.equal(new Set(codes).size, codes.length, 'every number is used once');
    assert.equal(merged.filter(a => /accounts receivable/i.test(a.name!)).length > 1, false);
    assert.equal(merged.filter(a => /accounts payable/i.test(a.name!)).length > 1, false);
    const names = new Set(merged.map(a => a.name!.toLowerCase()));
    for (const account of ids.flatMap(id => BUSINESS_TEMPLATES[id].accounts).filter(a => a.type === 'income' || a.type === 'expense')) {
      assert.ok(names.has(account.name!.toLowerCase()), `${account.name} is not lost`);
    }
    for (const account of merged) {
      const original = BUSINESS_TEMPLATES[ids.find(id => BUSINESS_TEMPLATES[id].accounts.some(a => a.name === account.name))!].accounts.find(a => a.name === account.name)!;
      assert.equal(account.type, original.type);
      assert.equal(account.code![0], original.code![0], `${account.name} stays among its own kind of number`);
    }
  }
  // a list that keeps two bank accounts apart still does, whichever list comes first
  for (const ids of [['enterprise_saas', 'retail'], ['retail', 'enterprise_saas']]) assert.ok(mergedTemplateAccounts(ids).some(a => a.name === 'Regional Operating Accounts'));
  assert.deepEqual(mergedTemplateAccounts(['retail', 'retail']).length, BUSINESS_TEMPLATES.retail.accounts.length);
});

test('two kinds that name one label differently share its general name', () => {
  assert.deepEqual(suggestedLabels(['regional_distributor']).find(d => d.id === 'location')?.name, 'Warehouse');
  const both = suggestedLabels(['regional_distributor', 'multi_brand_ecommerce']);
  assert.deepEqual(both.map(d => d.name), ['Region', 'Location', 'Brand']);
  const known = new Set(LABEL_CHOICES.map(d => d.id as string));
  for (const preset of BUSINESS_PRESETS) for (const label of preset.labels) assert.ok(known.has(label.id), `${label.id} can be unticked`);
});

test('presets preserve existing custom labels and roles, and new funds are self-balancing', () => {
  const custom = [{ id: 'fund', name: 'My custom fund', role: 'informational' as const }, { id: 'unrelated', name: 'Keep me' }];
  const merged = presetDimensions(custom, 'nonprofit');
  assert.deepEqual(merged.slice(0, 2), custom);
  assert.equal(merged.filter(d => d.id === 'fund').length, 1);
  assert.equal(labelRole(presetDimensions([], 'nonprofit').find(d => d.id === 'fund')!), 'self-balancing');
  assert.deepEqual(presetDimensions(merged, 'nonprofit'), merged, 'retry does not duplicate labels');
});

test('previous-year figures are reachable on the completed overview, but not for viewers', async () => {
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({ workspaces: [{ ...ws, setupCompletedAt: '2026-11-01' }] });
  markComponentCollectionsLoaded('accounts', 'transactions', 'customers', 'invoices', 'payments', 'bankLines');
  const view = render(<Dashboard />);
  fireEvent.click(screen.getByRole('button', { name: 'Add opening balances' }));
  assert.ok(screen.getByRole('heading', { name: 'Opening balances' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  assert.ok(screen.getByRole('button', { name: 'Add opening balances' }));
  view.unmount();
  setComponentWorkspace('viewer');
  markComponentCollectionsLoaded('accounts', 'transactions', 'customers', 'invoices', 'payments', 'bankLines');
  const viewerWorkspace = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({ workspaces: [{ ...viewerWorkspace, setupCompletedAt: '2026-11-01' }] });
  render(<Dashboard />);
  assert.equal(screen.queryByRole('button', { name: 'Add opening balances' }), null);
});


test('opening reply after a workspace switch cannot mark either workspace as imported', async () => {
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useLedgerStore.setState({ accounts: [makeChartAccount({ id: 'cash', name: 'Checking', type: 'asset', category: 'Cash' }), makeChartAccount({ id: 'obe', name: 'Opening Balance Equity', type: 'equity', category: 'Equity' })] });
  let finish!: (value: Response) => void;
  let calls = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async input => {
    if (!String(input).includes('/opening-balances')) return new Response('{}');
    calls++;
    return new Promise<Response>(resolve => { finish = resolve; });
  }) as typeof fetch;
  try {
    render(<OpeningBalancesSetup onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText(/Checking/), { target: { value: '1000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record opening balances' }));
    await waitFor(() => assert.equal(calls, 1));
    fireEvent.click(screen.getByRole('button', { name: 'Recording…' }));
    assert.equal(calls, 1, 'the pending write cannot be submitted twice');
    const other = { ...ws, id: 'other-books' };
    await act(async () => { useAuthStore.setState({ workspaces: [ws, other], currentWorkspaceId: other.id }); });
    await act(async () => { finish(new Response(JSON.stringify({ debitsCents: 100000 }), { status: 200 })); });
    assert.ok(useAuthStore.getState().workspaces.every(w => !w.openingBalanceDate));
    assert.equal(screen.queryByLabelText('Opening balances recorded'), null);
  } finally { globalThis.fetch = previousFetch; }
});

test('a refused opening-balance save keeps the entered figures available for retry', async () => {
  useLedgerStore.setState({ accounts: [makeChartAccount({ id: 'cash', name: 'Checking', type: 'asset', category: 'Cash' }), makeChartAccount({ id: 'obe', name: 'Opening Balance Equity', type: 'equity', category: 'Equity' })] });
  const calls = stubFetchWithBodies(409, { message: 'Period Locked' });
  render(<OpeningBalancesSetup onClose={() => {}} />);
  fireEvent.change(screen.getByLabelText(/Checking/), { target: { value: '1000' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record opening balances' })); });
  assert.equal(calls.length, 1);
  assert.equal((screen.getByLabelText(/Checking/) as HTMLInputElement).value, '1000');
  assert.equal((screen.getByRole('button', { name: 'Record opening balances' }) as HTMLButtonElement).disabled, false);
  assert.equal(useAuthStore.getState().getCurrentWorkspace()?.openingBalanceDate, undefined);
});
