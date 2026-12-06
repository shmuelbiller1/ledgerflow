import './helpers/dom';
import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, render } from '@testing-library/react';
import Sales from '../components/sales/Sales';
import Purchases from '../components/purchases/Purchases';
import FixedAssetsView from '../components/assets/FixedAssetsView';
import CreditNotesView from '../components/finance/CreditNotesView';
import PaymentsView from '../components/finance/PaymentsView';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';

const originalFetch = globalThis.fetch;

type ScreenCase = {
  name: string;
  render: () => React.ReactElement;
  collections: Parameters<typeof markComponentCollectionsLoaded>;
  expectedStatus: RegExp;
};

const FIVE_SCREENS: readonly ScreenCase[] = [
  {
    name: 'Sales',
    render: () => <Sales />,
    collections: ['creditNotes', 'customers', 'invoices', 'payments'],
    expectedStatus: /Loading invoices/i,
  },
  {
    name: 'Purchases',
    render: () => <Purchases />,
    collections: ['bills', 'vendors', 'recurring'],
    expectedStatus: /Loading bills/i,
  },
  {
    name: 'FixedAssetsView',
    render: () => <FixedAssetsView />,
    collections: ['assets', 'bills'],
    expectedStatus: /Loading assets/i,
  },
  {
    name: 'CreditNotesView',
    render: () => <CreditNotesView />,
    collections: ['bills', 'creditNotes', 'customers', 'invoices', 'vendorCredits', 'vendors'],
    expectedStatus: /Loading credit notes/i,
  },
  {
    name: 'PaymentsView',
    render: () => <PaymentsView />,
    collections: ['bills', 'customers', 'invoices', 'payments', 'vendors'],
    expectedStatus: /Loading payments/i,
  },
];

describe('F-5 Loading states: shared LoadingState on 5 screens without empty-state flicker (#68)', () => {
  beforeEach(() => {
    const ws = setComponentWorkspace();
    useUIStore.setState({ language: 'en', focusRecord: null });
    useDataNeedsStore.getState().resetLoaded(ws.id);
    useLedgerStore.setState({
      accounts: [],
      assets: [],
      bills: [],
      creditNotes: [],
      customers: [],
      invoices: [],
      payments: [],
      recurring: [],
      transactions: [],
      vendorCredits: [],
      vendors: [],
      truncatedCollections: {},
    });
    stubFetch(404);
  });

  afterEach(async () => {
    cleanup();
    globalThis.fetch = originalFetch;
    await getSupabase().auth.dispose();
  });

  for (const screenCase of FIVE_SCREENS) {
    test(`${screenCase.name}: renders shared [data-loading-state] while in-flight, then settles to empty state without flicker`, () => {
      const { container } = render(screenCase.render());

      const loadingNodes = container.querySelectorAll('[data-loading-state]');
      assert.ok(loadingNodes.length >= 1, `${screenCase.name} must render [data-loading-state] while collections load`);
      const statusText = Array.from(loadingNodes)
        .map((n) => n.textContent || '')
        .join(' ');
      assert.match(statusText, screenCase.expectedStatus);

      // Must NOT simultaneously show an EmptyState while loading (#68 empty-vs-loading flicker)
      assert.equal(
        container.querySelectorAll('[data-empty-state]').length,
        0,
        `${screenCase.name} must not flash empty state before collections finish loading`,
      );

      act(() => {
        markComponentCollectionsLoaded(...screenCase.collections);
      });

      assert.equal(
        container.querySelectorAll('[data-loading-state]').length,
        0,
        `${screenCase.name} must clear [data-loading-state] once collections mark loaded`,
      );
    });
  }

  test('codebase guard: all LoadingState imports across src/components resolve to src/components/ui/LoadingState.tsx', () => {
    const compRoot = path.resolve(process.cwd(), 'src/components');
    const canonical = path.resolve(compRoot, 'ui/LoadingState.tsx');
    assert.ok(fs.existsSync(canonical));

    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : /\.[jt]sx?$/.test(entry.name) ? [full] : [];
      });

    let consumers = 0;
    for (const file of walk(compRoot)) {
      if (file === canonical) continue;
      const src = fs.readFileSync(file, 'utf8');
      const match = src.match(/from\s+['"]([^'"]*LoadingState)['"]/);
      if (!match) continue;
      consumers++;
      const resolved = path.resolve(path.dirname(file), `${match[1]}.tsx`);
      assert.equal(resolved, canonical, `${path.relative(process.cwd(), file)} must import shared ui/LoadingState`);
    }
    assert.ok(consumers >= 50, `Expected at least 50 shared LoadingState screen consumers, found ${consumers}`);
  });
});
