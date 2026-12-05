/**
 * I-23 (help while typing): a bin typed in place on Reports → Bin locations suggests the bins that Location already
 * uses on the other items, most used first; another Location's bins are not offered.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import WarehouseBinLocationsPanel from '../components/reporting/WarehouseBinLocationsPanel';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { binLocationKey } from '../lib/warehouseWorkflows';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import type { InventoryItem, DimensionNode } from '../types';

const originalFetch = globalThis.fetch;
const ws = 'component-workspace';
const bin = (locationId: string, value: string) => ({ [binLocationKey(locationId)]: { locationId, bin: value, updatedAt: '2026-12-01T00:00:00Z', updatedByUid: 'u', updatedByName: 'U' } });
const item = (id: string, name: string, bins: Record<string, unknown> = {}) =>
  ({ id, name, sku: id.toUpperCase(), workspaceId: ws, itemType: 'inventory', quantityOnHand: 1, binLocations: bins } as unknown as InventoryItem);
const node = (id: string, description: string) => ({ id, dimensionId: 'location', description, status: 'active' } as unknown as DimensionNode);

beforeEach(() => {
  setComponentWorkspace();
  useUIStore.setState({ language: 'en' });
  markComponentCollectionsLoaded('inventory');
  stubFetch(404);
});
afterEach(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  await getSupabase().auth.dispose();
});

test('I-23: a bin suggests the bins this Location already uses, the most used first', () => {
  useLedgerStore.setState({
    dimensionNodes: [node('main', 'Main warehouse'), node('annex', 'Annex')],
    inventory: [
      item('a', 'Anchor', { ...bin('main', 'A-01'), ...bin('annex', 'X-9') }),
      item('b', 'Bolt', bin('main', 'B-02')),
      item('c', 'Clamp', bin('main', 'a-01')),
      item('d', 'Drill'),
    ],
    truncatedCollections: {},
  });
  render(<WarehouseBinLocationsPanel />);
  fireEvent.change(screen.getByLabelText('Bin location'), { target: { value: 'main' } });
  fireEvent.click(screen.getByRole('button', { name: /Edit Bin for Drill at Main warehouse/ }));
  const input = screen.getByLabelText(/Bin for Drill at Main warehouse/) as HTMLInputElement;
  const offered = [...(input.list?.querySelectorAll('option') || [])].map(o => o.getAttribute('value'));
  assert.deepEqual(offered, ['A-01', 'B-02'], 'A-01 is used twice (any case); the Annex bin X-9 is not offered');
});
