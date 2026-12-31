/** #1470 E18/E19: Flo's switch on the screen: amounts, kinds, who may change it, and the one press beside work that waited. */
import './helpers/dom';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import FloRecordingSetting from '../components/platform/settings/FloRecordingSetting';
import { FloDraftSteps } from '../components/intelligence/FloDraftSteps';
import { AssistantMessage } from '../components/intelligence/AssistantMessage';
import { forgetKeptLists } from '../lib/keptLists';
import { safeFloRecording, type FloRecordingReport, type FloRecordingSwitch } from '../lib/floRecording';
import { currencyDigits } from '../lib/currencyMinorUnits';
import { useAuthStore } from '../stores/useAuthStore';
import { setComponentWorkspace } from './helpers/componentFixtures';

const savedFetch = globalThis.fetch;
const CURRENCY = process.env.LF_TEST_CURRENCY || 'USD';
const minor = (major: number) => major * 10 ** currencyDigits(CURRENCY);
let sent: Array<Record<string, unknown>> = [];
const steps = ['a', 'b', 'c'].map(id => ({ id, command: 'vendor.create', state: 'pending', failureReason: null, preview: { title: `Add vendor ${id}`, lines: [] } }));

function books(role: 'owner' | 'bookkeeper' = 'owner', stored?: FloRecordingSwitch) {
  const workspace = setComponentWorkspace(role, CURRENCY);
  if (stored) useAuthStore.setState({ workspaces: [{ ...workspace, scheduledWorkflows: { floRecording: stored } } as never] });
  return workspace;
}
const on = (more: FloRecordingSwitch = {}): FloRecordingSwitch => ({ enabled: true, byUid: 'test-user', at: '2026-12-01T00:00:00.000Z', askAboveCents: minor(500), currency: CURRENCY, ...more });
const show = (waiting: FloRecordingReport['waiting'], onOpenRecording?: () => void) =>
  render(<FloDraftSteps base="/sandboxes" sandboxId="sb1" tick={0} currency={CURRENCY} waiting={waiting} onOpenRecording={onOpenRecording} />);
const itemOf = async (title: string) => (await screen.findByText(title)).closest('li')!;

describe('Flo records by itself: the owner’s switch', () => {
  beforeEach(() => {
    sent = [];
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      if (String(input).endsWith('/flo/recording')) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sent.push(body);
        return Response.json({ status: 'success', recording: on({ ...body, askAbovePerDayCents: (body.askAbovePerDayCents as number) || undefined } as FloRecordingSwitch) });
      }
      return Response.json({ id: 'sb1', revision: 'r1', steps });
    }) as typeof fetch;
  });
  afterEach(() => { cleanup(); forgetKeptLists(); globalThis.fetch = savedFetch; });

  test('off at the start and no amount is suggested; the owner types one, turns it on, and the kinds appear', async () => {
    books();
    render(<FloRecordingSetting />);
    assert.equal(screen.getByTestId('recording-state').textContent, 'Off');
    const turnOn = screen.getByRole('button', { name: 'Turn on' }) as HTMLButtonElement;
    assert.equal(turnOn.disabled, true);
    assert.equal(screen.queryAllByRole('checkbox').length, 0);
    const amount = screen.getByLabelText(`Always ask above (${CURRENCY})`);
    fireEvent.change(amount, { target: { value: '500' } }); fireEvent.blur(amount);
    await act(async () => { fireEvent.click(turnOn); });
    assert.deepEqual(sent, [{ enabled: true, askAboveCents: minor(500), askAbovePerDayCents: null }]);
    await waitFor(() => assert.match(screen.getByTestId('recording-state').textContent!, /^On: always asks above .*500/));
    const box = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
    assert.equal(box('Bills and credits from vendors').checked, true);
    assert.equal(box('New customers and vendors (name and contact only)').checked, false);
    assert.ok(screen.getByText(/^Always asks: paying, payroll, refunds/), 'what never has a switch is said');
    await act(async () => { fireEvent.click(box('New customers and vendors (name and contact only)')); });
    assert.deepEqual(sent[1], { enabled: true, askAboveCents: minor(500), groups: ['sales', 'bills', 'payments', 'bankEntries', 'stock', 'projects', 'details', 'corrections', 'parties'] });
  });

  test('others see what is on and cannot change it; it stops when the person who set it is no longer an owner', () => {
    books('bookkeeper', on({ byUid: 'another-owner' }));
    render(<FloRecordingSetting />);
    assert.match(screen.getByTestId('recording-state').textContent!, /^On:/);
    assert.ok(screen.getByText('Only an owner can change this.'));
    assert.equal(screen.queryByRole('button'), null);
    assert.equal((screen.getAllByRole('checkbox')[0]!.closest('fieldset') as HTMLFieldSetElement).disabled, true);
    cleanup();
    books('owner', on({ byUid: 'somebody-who-left' }));
    render(<FloRecordingSetting />);
    assert.match(screen.getByTestId('recording-state').textContent!, /^Stopped: the person who turned it on/);
  });

  test('beside work whose kind is off: offered once in the list, one press turns that kind on', async () => {
    books('owner', on());
    show([{ stepId: 'a', code: 'kind_off', group: 'parties' }, { stepId: 'b', code: 'kind_off', group: 'parties' }]);
    const first = await itemOf('Add vendor a');
    assert.equal(screen.getAllByRole('button', { name: 'Let Flo do this by itself next time' }).length, 1);
    assert.match((await itemOf('Add vendor b')).textContent!, /you did not let Flo do this kind/);
    assert.doesNotMatch((await itemOf('Add vendor c')).textContent!, /waits/);
    await act(async () => { fireEvent.click(within(first).getByRole('button', { name: 'Let Flo do this by itself next time' })); });
    assert.deepEqual(sent, [{ enabled: true, askAboveCents: minor(500), groups: ['sales', 'bills', 'payments', 'bankEntries', 'stock', 'projects', 'details', 'corrections', 'parties'] }]);
    await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Let Flo do this by itself next time' }), null));
  });

  test('“Not now” ends the offer for that kind, and a bookkeeper gets the reason without a button', async () => {
    books('owner', on());
    const waiting: FloRecordingReport['waiting'] = [{ stepId: 'a', code: 'kind_off', group: 'parties' }];
    show(waiting);
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    cleanup();
    show(waiting);
    await itemOf('Add vendor a');
    assert.equal(screen.queryByRole('button', { name: 'Not now' }), null, 'not asked again');
    cleanup();
    books('bookkeeper', on({ byUid: 'another-owner' }));
    show(waiting);
    assert.match((await itemOf('Add vendor a')).textContent!, /Flo may not do this kind of work by itself/);
    assert.equal(screen.queryByRole('button', { name: 'Let Flo do this by itself next time' }), null);
  });

  test('when the amount was the reason, the amount is what is offered', async () => {
    books('owner', on());
    let opened = 0;
    show([{ stepId: 'a', code: 'amount', group: 'bills' }], () => { opened++; });
    fireEvent.click(await screen.findByRole('button', { name: 'Change the amount' }));
    assert.equal(opened, 1);
  });

  test('the answer says what was recorded, with the way to undo it; a broken report says nothing', () => {
    books();
    render(<AssistantMessage message={{ id: 1, role: 'assistant', text: 'Done.', recording: { recorded: [{ stepId: 'a', title: 'Bill from Orchid Print Shop' }], waiting: [] } }} />);
    const box = screen.getByRole('status');
    assert.match(box.textContent!, /Flo recorded this:.*Bill from Orchid Print Shop/);
    assert.match(within(box).getByRole('link', { name: 'See or undo it in Who did what' }).getAttribute('href')!, /#audit$/);
    assert.equal(safeFloRecording({ recorded: 'x' }), undefined);
    assert.deepEqual(safeFloRecording({ recorded: [], waiting: [{ stepId: 'a', code: 'other' }, { stepId: 'b', code: 'rule', group: 'payroll' }] }),
      { recorded: [], waiting: [{ stepId: 'b', code: 'rule', group: null }] });
  });
});
