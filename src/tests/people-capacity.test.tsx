/**
 * CF-04: how much of each person's time a month held was used. By hand: 40 hours a week in October 2026 (31 days) is
 * 40 × 31 ÷ 7 = 177.142… hours = 10,629 minutes (rounded once); on 14 October it is 14 days = 80 hours = 4,800 minutes.
 */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { daysSoFar, personLoads } from '../areas/work/domain/capacity';
import PeopleLoad from '../areas/work/ui/PeopleLoad';
import { ratesProblem, type TimeRates } from '../areas/work/domain/timeEntries';

const logged = [{ person: 'ana', minutes: 6_000, billableMinutes: 4_500 }, { person: 'ben', minutes: 600, billableMinutes: 0 }];

describe('working time against logged time', () => {
  test('a whole month, a month still going, a month to come', () => {
    assert.deepEqual([daysSoFar('2026-10', '2026-12-25'), daysSoFar('2026-10', '2026-10-14'), daysSoFar('2026-11', '2026-10-14'), daysSoFar('2024-02', '2026-10-14')], [31, 14, 0, 29]);
    const of = (today: string) => personLoads({ logged, weekMinutes: { ana: 2_400 }, month: '2026-10', today }).find(l => l.person === 'ana')!;
    assert.deepEqual([of('2026-12-25').capacityMinutes, of('2026-12-25').freeMinutes], [10_629, 4_629]);
    assert.deepEqual([of('2026-10-14').capacityMinutes, of('2026-10-14').freeMinutes, of('2026-10-14').used], [4_800, -1_200, 1.25], 'more was logged than there was');
    assert.deepEqual([of('2026-09-30').capacityMinutes, of('2026-09-30').used], [0, null], 'nothing is divided by zero');
  });

  test('without hours a week nothing is claimed; hours without a logged minute are all free', () => {
    const loads = personLoads({ logged, weekMinutes: { ana: 2_400, cleo: 1_050 }, month: '2026-10', today: '2026-12-25' });
    assert.deepEqual(loads.map(l => l.person), ['ana', 'ben', 'cleo']);
    assert.deepEqual([loads[1].capacityMinutes, loads[1].freeMinutes, loads[1].used], [null, null, null]);
    assert.deepEqual([loads[2].capacityMinutes, loads[2].freeMinutes, loads[2].used], [4_650, 4_650, 0]);
  });

  test('a week holds no more than 168 hours', () => {
    assert.equal(ratesProblem({ weekMinutes: { ana: 10_080 } }), null);
    assert.equal(ratesProblem({ weekMinutes: { ana: 10_081 } }), 'A week has at most 168 hours');
    assert.ok(ratesProblem({ weekMinutes: { ana: -1 } }));
  });
});

describe('the table', () => {
  afterEach(() => cleanup());
  const names: Record<string, string> = { ana: 'Ana', ben: 'Ben' };
  const show = (canSet: boolean, onSaved: (rates: TimeRates) => void = () => undefined) => {
    const rates: TimeRates = { people: { ana: 9_000 }, weekMinutes: { ana: 2_400 } };
    render(<PeopleLoad loads={personLoads({ logged, weekMinutes: rates.weekMinutes!, month: '2026-10', today: '2026-10-14' })} nameOf={id => names[id]} workspaceId="w1" rates={rates} canSet={canSet} onSaved={onSaved} />);
  };
  const cells = (name: string) => within(screen.getByRole('rowheader', { name }).closest('tr')!).getAllByRole('cell').map(cell => cell.textContent);

  test('says what there was, what was logged and what is over', () => {
    show(false);
    assert.deepEqual(cells('Ana'), ['40', '80:00', '100:00', '75:00', '20:00 over', '125%']);
    assert.deepEqual(cells('Ben'), ['—', '—', '10:00', '0:00', '—', '—']);
    assert.equal(screen.queryByRole('textbox'), null, 'only who keeps the rates may type hours');
  });

  test('typing hours keeps the hourly rates and sends what the page showed before', async () => {
    const kept = { people: { ana: 9_000 }, weekMinutes: { ana: 2_400, ben: 1_170 } };
    const calls = stubFetchWithBodies(200, { rates: kept });
    let saved: TimeRates | null = null;
    show(true, rates => { saved = rates; });
    const box = screen.getByRole('textbox', { name: 'Hours a week of Ben' });
    fireEvent.change(box, { target: { value: '19,5' } });
    fireEvent.blur(box);
    await waitFor(() => assert.deepEqual(saved, kept));
    assert.equal(calls[0].method, 'PUT');
    assert.deepEqual(calls[0].body, { rates: kept, opened: { people: { ana: 9_000 }, weekMinutes: { ana: 2_400 } } });
  });

  test('what is no number of hours is not sent; an emptied box takes the hours away', async () => {
    const calls = stubFetchWithBodies(200, {});
    show(true);
    const box = screen.getByRole('textbox', { name: 'Hours a week of Ana' });
    for (const text of ['many', '169', '-2']) { fireEvent.change(box, { target: { value: text } }); fireEvent.blur(box); }
    assert.equal(calls.length, 0);
    fireEvent.change(box, { target: { value: '' } });
    fireEvent.blur(box);
    await waitFor(() => assert.equal(calls.length, 1));
    assert.deepEqual((calls[0].body as { rates: TimeRates }).rates.weekMinutes, {});
  });
});
