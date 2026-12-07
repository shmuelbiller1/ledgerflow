import './helpers/dom';
import React from 'react';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, render } from '@testing-library/react';
import Dashboard from '../components/Dashboard';
import Sales from '../components/sales/Sales';
import Purchases from '../components/purchases/Purchases';
import FixedAssetsView from '../components/assets/FixedAssetsView';
import CreditNotesView from '../components/finance/CreditNotesView';
import PaymentsView from '../components/finance/PaymentsView';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { getActiveSnapshotListenerCounts } from '../lib/db/firestore';
import { makeChartAccount, makeTransaction } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;

class NoopWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 3;
  url: string;
  protocol = '';
  extensions = '';
  bufferedAmount = 0;
  binaryType: BinaryType = 'blob';
  onopen: ((ev: Event) => unknown) | null = null;
  onmessage: ((ev: MessageEvent) => unknown) | null = null;
  onerror: ((ev: Event) => unknown) | null = null;
  onclose: ((ev: CloseEvent) => unknown) | null = null;
  constructor(url: string | URL) {
    super();
    this.url = String(url);
  }
  send(): void {}
  close(): void {}
}

/** Tracks net active event listeners and setInterval handles across mount/unmount cycles. */
function installResourceTracker() {
  const winListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  const docListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  const activeIntervals = new Set<ReturnType<typeof setInterval>>();

  const origWinAdd = window.addEventListener.bind(window);
  const origWinRem = window.removeEventListener.bind(window);
  const origDocAdd = document.addEventListener.bind(document);
  const origDocRem = document.removeEventListener.bind(document);
  const origSetInt = globalThis.setInterval.bind(globalThis);
  const origClrInt = globalThis.clearInterval.bind(globalThis);

  window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    if (listener) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(listener);
    }
    return origWinAdd(type, listener, options);
  }) as typeof window.addEventListener;

  window.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
    winListeners.get(type)?.delete(listener);
    return origWinRem(type, listener, options);
  }) as typeof window.removeEventListener;

  document.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    if (listener) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(listener);
    }
    return origDocAdd(type, listener, options);
  }) as typeof document.addEventListener;

  document.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
    docListeners.get(type)?.delete(listener);
    return origDocRem(type, listener, options);
  }) as typeof document.removeEventListener;

  globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
    const id = origSetInt(...args);
    activeIntervals.add(id);
    return id;
  }) as typeof setInterval;

  globalThis.clearInterval = ((id?: ReturnType<typeof setInterval>) => {
    if (id !== undefined) activeIntervals.delete(id);
    return origClrInt(id);
  }) as typeof clearInterval;

  const countMap = (m: Map<string, Set<EventListenerOrEventListenerObject>>) => {
    let n = 0;
    for (const s of m.values()) n += s.size;
    return n;
  };

  return {
    snapshot: () => ({
      windowListeners: countMap(winListeners),
      documentListeners: countMap(docListeners),
      intervals: activeIntervals.size,
    }),
    restore: () => {
      window.addEventListener = origWinAdd;
      window.removeEventListener = origWinRem;
      document.addEventListener = origDocAdd;
      document.removeEventListener = origDocRem;
      globalThis.setInterval = origSetInt;
      globalThis.clearInterval = origClrInt;
      for (const id of activeIntervals) origClrInt(id);
    },
  };
}

describe('F-12 & F-31 Memory / listener / interval leak checks', () => {
  beforeEach(() => {
    globalThis.WebSocket = NoopWebSocket as unknown as typeof WebSocket;
    globalThis.fetch = (async (input) =>
      new Response(JSON.stringify(String(input).includes('/rest/v1/') ? [] : { banks: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    const ws = setComponentWorkspace();
    useAuthStore.getState().setWorkspaces([{ ...ws, setupCompletedAt: '2026-10-11T12:00:00Z' }]);
    useUIStore.setState({ language: 'en', focusRecord: null, activeTab: 'dashboard' });
    markComponentCollectionsLoaded(
      'accounts',
      'assets',
      'auditLogs',
      'bills',
      'budgets',
      'creditNotes',
      'customers',
      'invoices',
      'payments',
      'recurring',
      'transactions',
      'vendorCredits',
      'vendors',
    );
    useLedgerStore.setState({
      accounts: [
        makeChartAccount({ id: 'acc-bank', code: '1010', name: 'Checking', type: 'asset', balanceCents: 50_000 }),
        makeChartAccount({ id: 'acc-rev', code: '4000', name: 'Revenue', type: 'revenue', balanceCents: -50_000 }),
      ],
      assets: [],
      bills: [],
      budgets: [],
      creditNotes: [],
      customers: [],
      invoices: [],
      payments: [],
      recurring: [],
      transactions: [
        makeTransaction({
          id: 'tx-session-0',
          workspaceId: 'component-workspace',
          date: '2026-07-01',
          description: 'Opening activity',
          status: 'completed',
          totalAmountCents: 2_000,
          lines: [
            { accountId: 'acc-bank', amountCents: 2_000 },
            { accountId: 'acc-rev', amountCents: -2_000 },
          ],
        }),
      ],
      vendorCredits: [],
      vendors: [],
      truncatedCollections: {},
    });
  });

  afterEach(async () => {
    cleanup();
    // Flush microtasks so useCollection's Promise.resolve().then(...) cleanup completes
    await act(async () => {
      await Promise.resolve();
    });
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = originalWebSocket;
    await getSupabase().removeAllChannels();
    const rt = getSupabase().realtime as unknown as {
      disconnect: () => void;
      reconnectTimer?: { reset: () => void };
      heartbeatTimer?: ReturnType<typeof setInterval>;
      _pendingDisconnectTimer?: ReturnType<typeof setTimeout>;
    };
    if (rt._pendingDisconnectTimer) clearTimeout(rt._pendingDisconnectTimer);
    rt.disconnect();
    rt.reconnectTimer?.reset();
    if (rt.heartbeatTimer) clearInterval(rt.heartbeatTimer);
    await getSupabase().auth.dispose();
  });

  test('F-12: 50 sequential screen navigations clean up listeners and intervals without linear accumulation', () => {
    const tracker = installResourceTracker();
    try {
      const views = [
        () => <Sales />,
        () => <Purchases />,
        () => <FixedAssetsView />,
        () => <CreditNotesView />,
        () => <PaymentsView />,
      ];

      // Warm up one cycle so module-singleton subscriptions initialize once
      for (const renderView of views) {
        const view = render(renderView());
        view.unmount();
      }
      const afterWarmup = tracker.snapshot();

      // Navigate across 50 screens (10 full cycles of the 5 screens)
      for (let step = 0; step < 50; step++) {
        const view = render(views[step % views.length]());
        view.unmount();
      }

      const after50 = tracker.snapshot();
      assert.equal(
        after50.intervals,
        afterWarmup.intervals,
        `Expected 0 leaked setInterval handles after 50 screen navigations (warmup=${afterWarmup.intervals}, after50=${after50.intervals})`,
      );
      assert.ok(
        after50.windowListeners - afterWarmup.windowListeners <= 2,
        `Window listeners grew across 50 screen navigations (${afterWarmup.windowListeners} -> ${after50.windowListeners})`,
      );
      assert.ok(
        after50.documentListeners - afterWarmup.documentListeners <= 2,
        `Document listeners grew across 50 screen navigations (${afterWarmup.documentListeners} -> ${after50.documentListeners})`,
      );
    } finally {
      tracker.restore();
    }
  });

  test('F-31: long Dashboard session (40 live store refreshes + visibility/focus cycles) stays leak-free', () => {
    const tracker = installResourceTracker();
    try {
      const mounted = render(<Dashboard />);
      const initialDomNodes = mounted.container.querySelectorAll('*').length;
      const afterMount = tracker.snapshot();

      for (let tick = 1; tick <= 40; tick++) {
        const day = String((tick % 28) + 1).padStart(2, '0');
        const cents = 2_000 + tick * 100;
        act(() => {
          useLedgerStore.setState({
            transactions: [
              makeTransaction({
                id: `tx-session-${tick}`,
                workspaceId: 'component-workspace',
                date: `2026-07-${day}`,
                description: `Live refresh #${tick}`,
                status: 'completed',
                totalAmountCents: cents,
                lines: [
                  { accountId: 'acc-bank', amountCents: cents },
                  { accountId: 'acc-rev', amountCents: -cents },
                ],
              }),
            ],
          });
          document.dispatchEvent(new window.Event('visibilitychange'));
          window.dispatchEvent(new window.Event('focus'));
        });
      }

      const endDomNodes = mounted.container.querySelectorAll('*').length;
      assert.ok(
        endDomNodes <= initialDomNodes + 150,
        `Dashboard DOM node count grew unboundedly over 40 session ticks (${initialDomNodes} -> ${endDomNodes})`,
      );

      const duringSession = tracker.snapshot();
      assert.equal(duringSession.intervals, afterMount.intervals, 'Dashboard leaked setInterval handles during long session');
      assert.equal(duringSession.windowListeners, afterMount.windowListeners, 'Dashboard leaked window listeners during long session');
      assert.equal(duringSession.documentListeners, afterMount.documentListeners, 'Dashboard leaked document listeners during long session');

      mounted.unmount();
      const afterUnmount = tracker.snapshot();
      assert.equal(afterUnmount.intervals, 0, 'All Dashboard intervals must clear on unmount');
      const dbListeners = getActiveSnapshotListenerCounts();
      assert.equal(dbListeners.localListeners, 0, 'All Dashboard live query localListeners must unsubscribe on unmount');
      assert.equal(dbListeners.fullReloadListeners, 0, 'All Dashboard fullReloadListeners must unsubscribe on unmount');
    } finally {
      tracker.restore();
    }
  });
});
