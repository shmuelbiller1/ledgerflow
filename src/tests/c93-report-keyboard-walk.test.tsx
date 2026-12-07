/**
 * C-93: every report screen the registry ships is usable without a mouse — named controls, the
 * real Tab order (roving tablists included), captioned tables, and zero critical/serious axe
 * findings — walked screen by screen rather than a chosen list.
 *
 * The walk mounts the whole report surface through the shared R-5 harness (`helpers/reportScreens`),
 * so it measures the same modules, stores and props as `report-speed-all-views.test.tsx`. Three
 * groups exist on purpose:
 *  - NON_SCREENS: the `*Report*` filename pattern catches helper modules that are not screens
 *    when mounted alone (CloseReportLink is a link inside the close-review journey);
 *  - KNOWN_UNWALKABLE: modules that only mount with props this harness does not build — the same
 *    tolerance R-5 records (their own suites and `e2e/keyboard.spec.ts` cover them in a browser);
 *  - everything else must pass the contract, or this test says exactly which screen regressed.
 *
 * The "manual" half of the task is `e2e/keyboard.spec.ts`'s journey walk in a real browser; this is
 * the exhaustive automated half.
 */
// The walk reuses the R-5 harness modules; failures are collected per screen, not thrown mid-loop.
import './helpers/dom';
import path from 'node:path';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { getSupabase } from '../lib/db/client';
import { buildSampleBusinessYear } from '../lib/sampleBusinessYear';
import InventoryWorkflowTabs from '../components/reporting/InventoryWorkflowTabs';
import {
  reportScreenPaths, sampleYearReportProps, seedSampleYear, withReportScreen,
} from './helpers/reportScreens';
import { assertScreenContract } from './helpers/accessibility';

/** Helper modules the screen-filename pattern catches; they are not walkable as screens. */
const NON_SCREENS = new Set(['CloseReportLink', 'ReportLabelFilter']);

/**
 * Mounts only with props/data the shared harness does not build (server-fallback views and
 * layout helpers). A NEW module joining this list fails the walk on purpose: either teach the
 * harness its props or record why it cannot be walked here.
 */
const KNOWN_UNWALKABLE = new Set([
  'AccountReportResult', 'BalanceSheetReport', 'ChartOfAccountsView', 'PartyReportLayout',
  'PivotSheetView', 'ReconciliationView', 'ReportSchedule', 'StatementChangePanel',
  'StatementColumns', 'TaxReportFrame', 'TransactionGridView',
]);

afterEach(async () => {
  getSupabase().realtime.disconnect(); await getSupabase().auth.dispose();
});

describe('C-93: the report surface, walked screen by screen', () => {
  test('every mounted report screen passes the keyboard and screen-reader contract', async () => {
    const fixture = buildSampleBusinessYear({ year: 2026, scale: 1 }); seedSampleYear(fixture);
    const props = sampleYearReportProps(fixture);

    const files = reportScreenPaths();
    assert.ok(files.length >= 150, `expected the whole report surface, found ${files.length} modules`);

    const failures: string[] = [];
    const unwalkable = new Set<string>();
    let walked = 0;

    for (const file of files) {
      const id = path.basename(file, '.tsx');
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
    assert.ok(walked >= 150, `walked ${walked} of ${files.length} report modules`);
    assert.deepEqual(
      [...unwalkable].sort(),
      [...KNOWN_UNWALKABLE].sort(),
      'a report module stopped mounting in the shared harness — teach it props here or document why it cannot be walked',
    );
  });

  test('the workflow tablist the walk accepts moves focus and activation with the arrow keys', () => {
    function TabHost() {
      const [value, setValue] = React.useState('bins');
      return (
        <InventoryWorkflowTabs
          label="Warehouse operations views"
          idPrefix="warehouse-operations"
          value={value}
          onChange={setValue}
          tabs={[
            { id: 'bins', label: 'Bin locations', panelId: 'panel-bins' },
            { id: 'pick-pack-ship', label: 'Pick, pack and ship', panelId: 'panel-pick' },
            { id: 'returns', label: 'Return authorizations', panelId: 'panel-returns' },
          ]}
        />
      );
    }
    render(<TabHost />);
    const first = screen.getByRole('tab', { name: 'Bin locations' });
    const second = screen.getByRole('tab', { name: 'Pick, pack and ship' });
    assert.equal(first.tabIndex, 0, 'the selected tab is the tablist keyboard stop');
    assert.equal(second.tabIndex, -1, 'the rest wait for the arrow keys');
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    assert.equal(document.activeElement, second, 'ArrowRight moves focus to the next tab');
    assert.equal(second.getAttribute('aria-selected'), 'true', 'ArrowRight activates the tab it focuses');
    assert.equal(second.tabIndex, 0, 'the roster follows the selection');
  });
});
