/**
 * Step 1 "Pick the kind of business": the kinds are proposed from the company's own words and
 * only ticked when the person confirms once. A setup plan can name only real kinds; unknown
 * kinds are refused before anything is saved.
 */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import SetupWizard from '../components/onboarding/SetupWizard';
import { proposeBusinessKinds } from '../areas/setup/domain/businessKindProposal';
import { setupPlanProblems, type SetupPlan } from '../lib/setupPlan';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import type { Workspace } from '../types';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';

const planWith = (business: Record<string, unknown>): SetupPlan => ({
  business: { currency: 'USD', ...business },
  labels: [], accounts: [], oldAccounts: [], rules: [], owners: [], whatGoesWhere: [], questions: [],
} as unknown as SetupPlan);

describe('Business kind is proposed from the person\'s words', () => {
  beforeEach(() => {
    stubFetchWithBodies(200, { status: 'success' });
    useAuthStore.setState({
      user: { uid: 'u1' } as never, isGuest: false, currentWorkspaceId: 'w1',
      workspaces: [{ id: 'w1', uid: 'u1', name: 'New books', currency: 'USD' } as unknown as Workspace],
    });
    useLedgerStore.setState({ accounts: [], transactions: [], dimensionNodes: [] });
  });
  afterEach(() => cleanup());

  test('kinds come from the words, in any of the three languages, and nothing is guessed without a fit', () => {
    assert.deepEqual(proposeBusinessKinds('We run a bakery shop with three counters'), ['retail']);
    assert.deepEqual(proposeBusinessKinds('Una panadería y tienda con tres mostradores'), ['retail']);
    assert.deepEqual(proposeBusinessKinds('מאפייה וחנות עם שלושה דלפקים'), ['retail']);
    assert.deepEqual(proposeBusinessKinds('We are a software agency building apps'), ['software_agency', 'saas']);
    assert.deepEqual(proposeBusinessKinds('We make things'), []);
    assert.deepEqual(proposeBusinessKinds(''), []);
  });

  test('the wizard proposes kinds from the description and ticks them only when the person confirms once', async () => {
    const calls = stubFetchWithBodies(200, { status: 'success' });
    render(<SetupWizard onStarted={() => {}} onDone={() => {}} />);
    const shop = screen.getByLabelText('Shop', { exact: true }) as HTMLInputElement;
    assert.equal(shop.checked, false);
    fireEvent.change(screen.getByLabelText('What does the business do? (optional)'), { target: { value: 'A neighbourhood bakery shop' } });
    assert.ok(screen.getByText(/these kinds fit: Shop/));
    assert.equal(shop.checked, false, 'a proposal waits for the person');
    fireEvent.click(screen.getByRole('button', { name: 'Use these kinds' }));
    assert.equal(shop.checked, true, 'one confirmation ticks them');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });
    const settings = calls.find(c => c.url.includes('/commands/workspace.settings'))!.body as { input: Record<string, unknown> };
    assert.equal(settings.input.businessType, 'retail');
    assert.ok((screen.getByLabelText('E-Commerce / Retail') as HTMLInputElement).checked);

    const other = stubFetchWithBodies(200, { status: 'success' });
    useAuthStore.setState({
      user: { uid: 'u1' } as never, isGuest: false, currentWorkspaceId: 'w1',
      workspaces: [{ id: 'w1', uid: 'u1', name: 'New books', currency: 'USD' } as unknown as Workspace],
    });
    cleanup();
    render(<SetupWizard onStarted={() => {}} onDone={() => {}} />);
    fireEvent.change(screen.getByLabelText('What does the business do? (optional)'), { target: { value: 'We make things' } });
    assert.equal(screen.queryByRole('button', { name: 'Use these kinds' }), null);
    assert.equal(other.length, 0);
  });

  test('a setup plan can name only real kinds of business', () => {
    assert.deepEqual(setupPlanProblems(planWith({ businessType: 'retail', businessTypes: ['retail', 'hospitality'] })), []);
    const bad = setupPlanProblems(planWith({ businessType: 'bakery', businessTypes: ['retail', 'bakery'] }));
    assert.ok(bad.some(p => /Kind of business "bakery"/.test(p)), bad.join('\n'));
  });

  test('the plan review names the kinds in words, not ids', async () => {
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('accounts', 'transactions');
    useDataNeedsStore.setState({ loadedWorkspaceId: 'component-workspace' });
    const { default: SetupPlanView } = await import('../components/onboarding/SetupPlanView');
    render(<SetupPlanView plan={planWith({ businessType: 'hospitality', businessTypes: ['hospitality'] })} language="en" currency="USD" answers={{}} onAnswer={() => {}} />);
    assert.ok(screen.getByText('Restaurant or café'));
    assert.equal(screen.queryByText('hospitality'), null);
  });
});
