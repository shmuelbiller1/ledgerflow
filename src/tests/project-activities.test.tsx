/**
 * CF-02: the kinds of work of a project, with the hours planned and logged. By hand: Drawings planned 10 hours = 600
 * minutes, logged 90 + 45 = 135, so 465 are left (7:45); Site visit planned 1 hour, logged 80, so 20 minutes over.
 */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { activitiesOf, activityKey, activityName, activityTime, withActivity } from '../areas/work/domain/activities';
import ProjectActivities from '../areas/work/ui/ProjectActivities';
import TimeRatesPanel from '../components/collaboration/TimeRatesPanel';
import TimeView from '../components/collaboration/TimeView';
import { entryValueCents, invoiceLinesFromTime, rateFor, ratesProblem, ratesUsedBy, timeProblem, type TimeEntry, type TimeRates } from '../areas/work/domain/timeEntries';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Project } from '../types';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { expectedMoney, inputMoney } from './helpers/currencyExpectations';

const project = (over: Partial<Project> = {}): Project => ({
  id: 'pier', uid: 'u', workspaceId: 'w1', name: 'Old pier', type: 'general', status: 'active', budgetCents: 0, dimensions: [], createdAt: '2026-01-02',
  laborBuckets: [{ id: 'draw', name: 'Drawings', estimatedHours: 10 }, { id: 'visit', name: 'Site visit', estimatedHours: 1 }, { id: 'admin', name: 'Letters' }], ...over,
});
const entry = (over: Partial<TimeEntry>): TimeEntry => ({
  id: 't1', kind: 'timeEntry', workspaceId: 'w1', person: 'ana', date: '2026-10-05', minutes: 90, description: 'North side', customerId: 'c1', projectId: 'pier', activityId: 'draw',
  billable: true, status: 'approved', createdAt: '2026-10-05T10:00:00Z', ...over,
});
const logged = [entry({}), entry({ id: 't2', minutes: 45 }), entry({ id: 't3', activityId: 'visit', minutes: 80 }), entry({ id: 't4', activityId: undefined, minutes: 30 }),
  entry({ id: 't5', activityId: 'gone', minutes: 5 }), entry({ id: 't6', projectId: 'other', minutes: 999 })];
afterEach(() => cleanup());

describe('planned and logged', () => {
  test('each kind of work, and what names none of the list', () => {
    const { rows, otherMinutes } = activityTime('pier', activitiesOf(project()), logged);
    assert.deepEqual(rows.map(r => [r.name, r.plannedMinutes, r.loggedMinutes, r.leftMinutes]), [['Drawings', 600, 135, 465], ['Site visit', 60, 80, -20], ['Letters', 0, 0, null]]);
    assert.equal(otherMinutes, 35);
  });

  test('a list that is damaged is read as far as it goes; changing one row keeps what else it holds', () => {
    assert.deepEqual(activitiesOf(project({ laborBuckets: [null, { id: 'x' }, { id: 'y', name: ' Paint ', estimatedHours: -3 }] as never })), [{ id: 'y', name: 'Paint', plannedMinutes: 0 }]);
    assert.deepEqual(activitiesOf(undefined), []);
    const kept = withActivity({ laborBuckets: [{ id: 'draw', name: 'Drawings', rateCents: 5, estimatedHours: 10 }] }, { id: 'draw', name: 'Drawings', plannedMinutes: 90 });
    assert.deepEqual(kept, [{ id: 'draw', name: 'Drawings', rateCents: 5, estimatedHours: 1.5 }]);
  });
});

describe('the rate of a kind of work', () => {
  const rates: TimeRates = { activities: { [activityKey('pier', 'draw')]: 12_000, [activityKey('other', 'draw')]: 1 }, projects: { pier: 9_000 }, customers: { c1: 8_000 }, people: { ana: 7_000 } };
  test('comes after the entry\'s own and before the project\'s, and belongs to one project only', () => {
    assert.deepEqual([rateFor(entry({ rateCents: 1_500 }), rates), rateFor(entry({}), rates), rateFor(entry({ activityId: 'visit' }), rates), rateFor(entry({ projectId: undefined }), rates)], [1_500, 12_000, 9_000, 8_000]);
    assert.equal(entryValueCents(entry({}), rates), 18_000, '1:30 at 12000 an hour');
    assert.ok(ratesProblem({ activities: { a: 1.5 } }));
  });

  test('somebody who only bills the time is told the rates it uses and no others', () => {
    assert.deepEqual(ratesUsedBy([entry({})], rates).activities, { 'pier/draw': 12_000 });
    assert.equal('activities' in ratesUsedBy([entry({ activityId: undefined })], rates), false);
  });

  test('the invoice line says which kind of work it was', () => {
    const [line] = invoiceLinesFromTime([entry({})], rates, undefined, e => activityName([project()], e));
    assert.equal(line.description, '2026-10-05 · Drawings · North side (1:30 h)');
    assert.equal(line.amountCents, 18_000);
  });

  test('a kind of work without its project is refused', () => {
    const input = { date: '2026-10-05', minutes: 5, description: 'Work', activityId: 'draw' };
    assert.equal(timeProblem(input), 'A kind of work belongs to a project: choose the project too');
    assert.equal(timeProblem({ ...input, projectId: 'pier' }), null);
  });
});

describe('on the project', () => {
  type Saved = { id: string; data: Partial<Project> };
  const show = (role: 'owner' | 'viewer', canWrite = role === 'owner') => {
    setComponentWorkspace(role);
    const saved: Saved[] = [];
    const calls = stubFetchWithBodies(200, { entries: logged });
    render(<ProjectActivities project={project()} canWrite={canWrite} onSave={async (id, data) => { saved.push({ id, data }); }} />);
    return { saved, calls };
  };
  const cells = (name: string) => within(screen.getByRole('rowheader', { name }).closest('tr')!).getAllByRole('cell').map(cell => cell.textContent);

  test('an owner sees planned, logged and left', async () => {
    show('owner');
    await screen.findByText('Logged');
    assert.deepEqual(cells('Drawings').slice(1, 3), ['2:15', '7:45']);
    assert.deepEqual(cells('Site visit').slice(1, 3), ['1:20', '0:20 over']);
    assert.deepEqual(cells('Letters').slice(1, 3), ['0:00', '—']);
    assert.ok(screen.getByText('0:35 h on this project name no kind of work from this list.'));
  });

  test('somebody who sees only their own time is not shown a sum that would be too low', () => {
    const { calls } = show('viewer');
    assert.equal(calls.length, 0);
    assert.equal(screen.queryByText('Logged'), null);
    assert.equal(screen.queryByRole('textbox'), null);
    assert.deepEqual(cells('Drawings'), ['10']);
  });

  test('adding, planning and taking off', async () => {
    const { saved } = show('owner');
    const add = (name: string, hours: string) => {
      fireEvent.change(screen.getByLabelText('New kind of work'), { target: { value: name } });
      fireEvent.change(screen.getByLabelText('Hours'), { target: { value: hours } });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    };
    add('drawings', '2');
    add('Paint', 'many');
    assert.equal(saved.length, 0, 'a name twice and hours that are no number are not saved');
    add('Paint', '7,5');
    await waitFor(() => assert.equal(saved.length, 1));
    assert.deepEqual(saved[0].data.laborBuckets?.slice(3).map(({ name, estimatedHours }) => [name, estimatedHours]), [['Paint', 7.5]]);
    await waitFor(() => assert.equal((screen.getByLabelText('New kind of work') as HTMLInputElement).value, ''));
    const box = screen.getByRole('textbox', { name: 'Planned hours of Letters' });
    fireEvent.change(box, { target: { value: '3' } });
    fireEvent.blur(box);
    await waitFor(() => assert.deepEqual(saved[1]?.data.laborBuckets?.[2], { id: 'admin', name: 'Letters', estimatedHours: 3 }));
    window.confirm = () => true;
    await waitFor(() => assert.equal(screen.getByRole('button', { name: 'Remove Letters' }).hasAttribute('disabled'), false));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Letters' }));
    await waitFor(() => assert.deepEqual(saved[2]?.data.laborBuckets?.map(b => b.id), ['draw', 'visit']));
  });
});

describe('on Time', () => {
  test('the kinds of work are those of the chosen project, and another project forgets the choice', async () => {
    const workspace = setComponentWorkspace('owner');
    useLedgerStore.setState({ customers: [], invoices: [], projects: [project({ workspaceId: workspace.id }), project({ id: 'barn', name: 'Barn', workspaceId: workspace.id, laborBuckets: [] })] });
    const calls = stubFetchWithBodies(200, { entries: [], entry: entry({}), rates: {}, canApprove: true });
    render(<TimeView />);
    await screen.findByText('Hourly rates');
    assert.equal(screen.queryByLabelText('Kind of work'), null);
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'pier' } });
    fireEvent.change(screen.getByLabelText('Kind of work'), { target: { value: 'visit' } });
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'barn' } });
    assert.equal(screen.queryByLabelText('Kind of work'), null);
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'pier' } });
    assert.equal((screen.getByLabelText('Kind of work') as HTMLSelectElement).value, '');
    fireEvent.change(screen.getByLabelText('Kind of work'), { target: { value: 'draw' } });
    fireEvent.change(screen.getByLabelText('How long'), { target: { value: '1:30' } });
    fireEvent.change(screen.getByLabelText('What was done'), { target: { value: 'North side' } });
    fireEvent.click(screen.getByLabelText('Billable'));
    fireEvent.click(screen.getByRole('button', { name: 'Log it' }));
    await waitFor(() => assert.ok(calls.some(c => c.method === 'POST')));
    const sent = calls.find(c => c.method === 'POST')!.body as { activityId?: string; projectId?: string };
    assert.deepEqual([sent.projectId, sent.activityId], ['pier', 'draw']);
  });

  test('its rate is set beside the others, in the books\' currency', async () => {
    const workspace = setComponentWorkspace('owner');
    useLedgerStore.setState({ customers: [], projects: [project({ workspaceId: workspace.id })] });
    const before: TimeRates = { projects: { pier: 9_000 }, activities: { 'pier/visit': 6_000 } };
    const calls = stubFetchWithBodies(200, {});
    render(<TimeRatesPanel workspaceId={workspace.id} rates={before} onSaved={() => undefined} people={[]} />);
    if (!screen.queryByLabelText('For')) fireEvent.click(screen.getByText('Hourly rates'));
    assert.ok((document.body.textContent ?? '').replace(/\s/g, ' ').includes(`A kind of work: Old pier · Site visit · ${expectedMoney(6_000)}`.replace(/\s/g, ' ')), document.body.textContent ?? '');
    fireEvent.change(screen.getByLabelText('For'), { target: { value: 'activities' } });
    fireEvent.change(screen.getByLabelText('Which'), { target: { value: 'pier/draw' } });
    fireEvent.change(screen.getByLabelText('An hour'), { target: { value: inputMoney(12_000) } });
    fireEvent.click(screen.getByRole('button', { name: 'Set the rate' }));
    await waitFor(() => assert.equal(calls.length, 1));
    assert.deepEqual((calls[0].body as { rates: TimeRates }).rates, { ...before, activities: { 'pier/visit': 6_000, 'pier/draw': 12_000 } });
  });
});
