/**
 * A browser-like document for component tests (jsdom). Import this first in a *.test.tsx file.
 * The app's database layer is never reached: tests stub fetch and the stores.
 *
 * "first" is not a style point: @testing-library/dom reads `document` off the global when it loads, so
 * importing it (or @testing-library/react) before this file leaves every `screen` query reporting that
 * there is no document — while `render` goes on working, which makes it look like something else.
 */
import { afterEach } from 'node:test';
import { forgetKeptLists } from '../../lib/keptLists';
import 'global-jsdom/register';
import './domAssert';
import { GoTrueClient } from '@supabase/auth-js';
import { RealtimeChannel, RealtimeClient } from '@supabase/realtime-js';
import { TEST_CURRENCY } from './testCurrency';

// the books' currency before any workspace loads (read by useLedgerStore and formatCurrency); USD
// unless this is the yen/KWD run (see testCurrency.ts)
(window as unknown as { __ledgerBaseCurrency?: string }).__ledgerBaseCurrency = TEST_CURRENCY;

// jsdom has no layout; motion and some widgets ask for these
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
if (!('ResizeObserver' in window)) {
  (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
// recharts' ResponsiveContainer reads the global, not window's: report screens now open with a chart (D-52..D-56,
// D-38), so every screen test needs it, not only the chart tests that used to set it themselves
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = window.ResizeObserver;
}
if (typeof globalThis.BroadcastChannel !== 'undefined') {
  class MockBroadcastChannel extends EventTarget {
    name: string;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onmessageerror: ((event: MessageEvent) => void) | null = null;
    constructor(name: string) {
      super();
      this.name = name;
    }
    postMessage(_message: unknown) {}
    close() {}
  }
  globalThis.BroadcastChannel = MockBroadcastChannel as unknown as typeof BroadcastChannel;
  if (typeof window !== 'undefined') {
    (window as unknown as { BroadcastChannel: unknown }).BroadcastChannel = MockBroadcastChannel;
  }
}

// In test environment, stub RealtimeClient/RealtimeChannel transport and GoTrueClient.dispose so component
// tests never open outbound WebSockets, arm infinite Phoenix rejoin timers, or leave the 50s
// _pendingDisconnectTimer holding the Node test worker alive after subtests finish (CI-HANG).
RealtimeClient.prototype.connect = function connect() {};
RealtimeChannel.prototype.subscribe = function subscribe() {
  return this;
};
RealtimeChannel.prototype.unsubscribe = async function unsubscribe(
  this: RealtimeChannel & { socket?: { _remove?: (ch: RealtimeChannel) => void } },
) {
  this.teardown();
  this.socket?._remove?.(this);
  return 'ok';
};
(RealtimeClient.prototype as unknown as { _schedulePendingDisconnect: (this: RealtimeClient) => void })._schedulePendingDisconnect =
  function _schedulePendingDisconnect(this: RealtimeClient) {
    void this.disconnect();
  };
RealtimeClient.prototype.disconnect = async function disconnect(
  this: RealtimeClient & { _cancelPendingDisconnect?: () => void; channels?: RealtimeChannel[] },
) {
  this._cancelPendingDisconnect?.();
  if (Array.isArray(this.channels)) {
    for (const ch of this.channels) ch.teardown();
    this.channels = [];
  }
  return 'ok';
};
GoTrueClient.prototype.dispose = async function dispose(this: { stopAutoRefresh?: () => void }) {
  if (typeof this.stopAutoRefresh === 'function') {
    this.stopAutoRefresh();
  }
};

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A new invoice reserves its number at save, so the generic 404 stub still answers that one request. */
function invoiceNumberStub(input: RequestInfo | URL, init?: RequestInit): Response | null {
  if (!String(input).includes('/next-number') || typeof init?.body !== 'string') return null;
  try {
    return JSON.parse(init.body)?.type === 'invoice' ? Response.json({ number: 'INV-100' }) : null;
  } catch {
    return null;
  }
}

/** fetch that answers every call with `status` and records the URLs asked for. */
export function stubFetch(status = 404, body: unknown = {}): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const invoiceNumber = invoiceNumberStub(input, init);
    if (invoiceNumber) return invoiceNumber;
    urls.push(String(input));
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return urls;
}

export interface FetchCall { url: string; method: string; body: unknown }

/** fetch that answers every call with `status` and records URL, method and JSON body (live array). */
export function stubFetchWithBodies(status = 404, body: unknown = {}): FetchCall[] {
  const calls: FetchCall[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const invoiceNumber = invoiceNumberStub(input, init);
    if (invoiceNumber) return invoiceNumber;
    calls.push({ url: String(input), method: init?.method || 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return calls;
}

/** The same for the bank page, which also asks for lines that pay an invoice or bill: there are none, and the asking is not listed. */
export function stubBankPageFetch(status?: number, body?: unknown): FetchCall[] {
  const calls = stubFetchWithBodies(status, body);
  const send = globalThis.fetch;
  globalThis.fetch = (async (input, init) => (String(input).includes('/bank-lines/matches') ? Response.json({ matches: [] }) : send(input, init))) as typeof fetch;
  return calls;
}

// a filter chosen in one test is not there in the next one, as after loading the page again
afterEach(forgetKeptLists);
