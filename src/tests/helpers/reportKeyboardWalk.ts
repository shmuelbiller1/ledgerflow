/**
 * The walk of C-93 (`c93-report-keyboard-walk.test.tsx` says what it holds). It is one long look at every report, so
 * two test files share it: each stays well under the five minutes one test may take.
 */
import path from 'node:path';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { byCodeUnit } from '../../lib/codeUnitOrder';
import { getSupabase } from '../../lib/db/client';
import { buildSampleBusinessYear } from '../../lib/sampleBusinessYear';
import { reportScreenPaths, sampleYearReportProps, seedSampleYear, withReportScreen } from './reportScreens';
import { assertScreenContract } from './accessibility';

/** Helper modules the screen-filename pattern catches; they are not walkable as screens. */
const NON_SCREENS = new Set(['CloseReportLink', 'ReportLabelFilter']);

/**
 * Mounts only with props/data the shared harness does not build (server-fallback views and
 * layout helpers). A NEW module joining this list fails the walk on purpose: either teach the
 * harness its props or record why it cannot be walked here.
 */
const KNOWN_UNWALKABLE = new Set([
  'AccountReportResult', 'BalanceSheetReport', 'ChartOfAccountsView',
  'OwnPagePartView', // one part of a page a person put together; OwnPagesView gives it what to show
  'PartyReportLayout',
  'PivotSheetView', 'ReconciliationView', 'ReportSchedule', 'StatementChangePanel',
  'StatementColumns', 'TaxReportFrame', 'TransactionGridView',
]);

/** Every second report, from the first (`0`) or from the second (`1`). */
export function walkReportScreens(half: 0 | 1): void {
  afterEach(async () => {
    getSupabase().realtime.disconnect(); await getSupabase().auth.dispose();
  });

  test('every mounted report screen passes the keyboard and screen-reader contract', async () => {
    const fixture = buildSampleBusinessYear({ year: 2026, scale: 1 }); seedSampleYear(fixture);
    const props = sampleYearReportProps(fixture);

    const all = reportScreenPaths();
    assert.ok(all.length >= 150, `expected the whole report surface, found ${all.length} modules`);
    const name = (file: string) => path.basename(file, '.tsx');
    const gone = [...KNOWN_UNWALKABLE].filter(id => !all.some(file => name(file) === id));
    assert.deepEqual(gone, [], 'no longer a report module: take it off the list');
    const files = all.filter((_, at) => at % 2 === half);

    const failures: string[] = [];
    const unwalkable = new Set<string>();
    let walked = 0;

    for (const file of files) {
      const id = name(file);
      if (NON_SCREENS.has(id)) continue;
      const result = await withReportScreen(file, props, async container => {
        try {
          // Tables are asserted when the screen renders one; a card-only report has none to name.
          await assertScreenContract({ container }, id, { tables: Boolean(container.querySelector('table')) });
          walked += 1;
        } catch (err) {
          failures.push(`${id}: ${(err as Error).message.slice(0, 300)}`);
        }
      });
      if (result.error) unwalkable.add(id);
    }

    assert.deepEqual(failures, [], `reports failing the C-3/C-4 contract:\n${failures.join('\n')}`);
    assert.ok(walked >= 75, `walked ${walked} of ${files.length} report modules`);
    assert.deepEqual(
      [...unwalkable].sort(byCodeUnit),
      [...KNOWN_UNWALKABLE].filter(id => files.some(file => name(file) === id)).sort(byCodeUnit),
      'a report module stopped mounting in the shared harness — teach it props here or document why it cannot be walked',
    );
  });
}
