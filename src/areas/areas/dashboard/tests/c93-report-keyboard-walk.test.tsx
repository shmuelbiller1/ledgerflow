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
 * the exhaustive automated half, shared with `c93-report-keyboard-walk-2.test.ts`.
 */
// The walk reuses the R-5 harness modules; failures are collected per screen, not thrown mid-loop.
import './helpers/dom';
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import InventoryWorkflowTabs from '../components/reporting/InventoryWorkflowTabs';
import { walkReportScreens } from './helpers/reportKeyboardWalk';

describe('C-93: the report surface, walked screen by screen', () => {
  walkReportScreens(0);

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
