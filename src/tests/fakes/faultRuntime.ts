/**
 * Test-only runtime ports that honour the phase 0 FaultPlan fields beyond failOnCall:
 *  - deliveredTwice: the listed webhook event ids are delivered two times;
 *  - reorder: the listed event id is moved one place earlier;
 *  - crashAfter: the provider call succeeds, then the caller's commit step throws before writing;
 *  - moveClockMs: the fake clock starts moved by this amount.
 *
 * Fakes only: no live service, fictional ids, no keys.
 */
import type { Clock, FaultPlan, HttpPort, Runtime } from '../../areas/platform/domain/authz/runtimePorts';
import { createRuntime } from '../../areas/platform/server/authz/runtime';
import { fakeClock, fakeIds, type CallLog } from './authzRuntime';

export interface FaultWebhookEvent {
  id: string;
  type: string;
  paymentId?: string;
  amountMinor?: number;
  currency?: string;
}

export interface FaultRuntime extends Runtime {
  calls: CallLog[];
  clock: Clock & { advance(ms: number): void; set(ms: number): void };
  /** Transfer calls that reached the provider and created a transfer. */
  transfers: Array<{ idempotencyKey: string; providerTransferId: string; amountMinor: number }>;
}

export function createFaultRuntime(options: { now?: number; faults?: FaultPlan } = {}): FaultRuntime {
  const faults = options.faults ?? {};
  const clock = fakeClock((options.now ?? 1_800_000_000_000) + (faults.moveClockMs ?? 0));
  const calls: CallLog[] = [];
  const transfersByKey = new Map<string, { providerTransferId: string; amountMinor: number }>();
  const transfers: FaultRuntime['transfers'] = [];
  const note = (port: string, method: string, args: unknown[], result: unknown) => {
    calls.push({ port, method, args });
    return result;
  };
  const fail = (port: string, method: string) => {
    const plan = faults.failOnCall;
    const count = calls.filter(call => call.port === port && call.method === method).length;
    if (plan && plan.port === port && plan.call === count) {
      if (plan.mode === 'timeout') throw Object.assign(new Error(`${port} timed out`), { code: 'ETIMEDOUT' });
      throw new Error(`${port} failed`);
    }
  };
  const stripe = {
    constructEvent(payload: string | Buffer, signature: string, secret: string) {
      note('stripe', 'constructEvent', [payload, signature, secret], undefined);
      fail('stripe', 'constructEvent');
      return { id: 'evt_fake', type: 'fake.event' };
    },
    async createTransfer(params: Record<string, unknown>) {
      note('stripe', 'createTransfer', [params], undefined);
      const key = String(params.idempotencyKey ?? '');
      const existing = transfersByKey.get(key);
      if (existing) return { id: existing.providerTransferId };
      fail('stripe', 'createTransfer');
      const created = { providerTransferId: `tr_fake_${transfers.length + 1}`, amountMinor: Number(params.amount ?? 0) };
      transfersByKey.set(key, created);
      transfers.push({ idempotencyKey: key, ...created });
      const crash = faults.crashAfter;
      const createCalls = calls.filter(call => call.port === 'stripe' && call.method === 'createTransfer').length;
      if (crash && crash.port === 'stripe' && crash.call === createCalls) {
        throw Object.assign(new Error('crashed after provider call'), { code: 'CRASH_AFTER_PROVIDER' });
      }
      return { id: created.providerTransferId };
    },
    async createCheckoutSession(params: Record<string, unknown>) {
      note('stripe', 'createCheckoutSession', [params], undefined);
      fail('stripe', 'createCheckoutSession');
      return { id: 'cs_fake', url: 'https://example.test/checkout/cs_fake' };
    },
  };
  const http: HttpPort = {
    async request(input) {
      note('http', 'request', [input], undefined);
      fail('http', 'request');
      return { status: 200, body: '{}' };
    },
  };
  const runtime = createRuntime({
    clock,
    ids: fakeIds(),
    stripe,
    plaid: { verifyWebhook: () => true, syncTransactions: async () => ({ added: 0 }) },
    email: { send: async () => ({ id: 'mail_fake' }) },
    llm: { generate: async () => ({ text: 'fake' }) },
    http,
    ...(options.faults ? { faults: options.faults } : {}),
  });
  return { ...runtime, calls, clock, transfers } as FaultRuntime;
}

/**
 * Deliver a list of webhook events in the order the FaultPlan asks for: listed events are moved
 * one place earlier (reorder) and listed events are delivered twice (deliveredTwice).
 */
export function plannedWebhookDeliveries<T extends FaultWebhookEvent>(events: readonly T[], faults: FaultPlan = {}): T[] {
  const ordered = [...events];
  for (const id of faults.reorder ?? []) {
    const index = ordered.findIndex(event => event.id === id);
    if (index > 0) {
      const [event] = ordered.splice(index, 1);
      ordered.splice(index - 1, 0, event);
    }
  }
  const withDuplicates: T[] = [];
  const twice = new Set(faults.deliveredTwice ?? []);
  for (const event of ordered) {
    withDuplicates.push(event);
    if (twice.has(event.id)) withDuplicates.push(event);
  }
  return withDuplicates;
}
