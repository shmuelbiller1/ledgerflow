/**
 * Fake runtime for authz tests: a movable clock, deterministic ids and recording ports.
 * Test-only; never imported by production code.
 */
import type {
  Clock, EmailPort, FaultPlan, HttpPort, IdGenerator, LlmPort, PlaidPort, Runtime, StripePort,
} from '../../areas/platform/domain/authz/runtimePorts';
import { createRuntime } from '../../areas/platform/server/authz/runtime';

export interface CallLog {
  port: string;
  method: string;
  args: unknown[];
}

export function fakeClock(start: number): Clock & { advance(ms: number): void; set(ms: number): void } {
  let value = start;
  return {
    now: () => value,
    advance(ms: number) { value += ms; },
    set(ms: number) { value = ms; },
  };
}

export function fakeIds(prefix = 'id'): IdGenerator & { count(): number } {
  let n = 0;
  return { next: (name: string) => `${prefix}_${name}_${++n}`, count: () => n };
}

export function createFakeRuntime(options: { now?: number; faults?: FaultPlan } = {}): Runtime & { calls: CallLog[]; clock: ReturnType<typeof fakeClock> } {
  const calls: CallLog[] = [];
  const clock = fakeClock(options.now ?? 1_800_000_000_000);
  const note = (port: string, method: string, args: unknown[], result: unknown) => {
    calls.push({ port, method, args });
    return result;
  };
  const fail = (port: string, method: string) => {
    const plan = options.faults?.failOnCall;
    const count = calls.filter(call => call.port === port && call.method === method).length;
    if (plan && plan.port === port && plan.call === count) {
      if (plan.mode === 'timeout') throw Object.assign(new Error(`${port} timed out`), { code: 'ETIMEDOUT' });
      throw new Error(`${port} failed`);
    }
  };
  const stripe: StripePort = {
    constructEvent(payload, signature, secret) {
      note('stripe', 'constructEvent', [payload, signature, secret], undefined);
      fail('stripe', 'constructEvent');
      return { id: 'evt_fake', type: 'fake.event' };
    },
    async createTransfer(params) {
      note('stripe', 'createTransfer', [params], undefined);
      fail('stripe', 'createTransfer');
      return { id: 'tr_fake' };
    },
    async createCheckoutSession(params) {
      note('stripe', 'createCheckoutSession', [params], undefined);
      fail('stripe', 'createCheckoutSession');
      return { id: 'cs_fake', url: 'https://example.test/checkout/cs_fake' };
    },
  };
  const plaid: PlaidPort = {
    verifyWebhook(body, headers) {
      note('plaid', 'verifyWebhook', [body, headers], undefined);
      fail('plaid', 'verifyWebhook');
      return true;
    },
    async syncTransactions(itemId) {
      note('plaid', 'syncTransactions', [itemId], undefined);
      fail('plaid', 'syncTransactions');
      return { added: 0 };
    },
  };
  const email: EmailPort = {
    async send(message) {
      note('email', 'send', [message], undefined);
      fail('email', 'send');
      return { id: 'mail_fake' };
    },
  };
  const llm: LlmPort = {
    async generate(request) {
      note('llm', 'generate', [request], undefined);
      fail('llm', 'generate');
      return { text: 'fake' };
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
    plaid,
    email,
    llm,
    http,
    ...(options.faults ? { faults: options.faults } : {}),
  });
  return { ...runtime, calls, clock } as Runtime & { calls: CallLog[]; clock: ReturnType<typeof fakeClock> };
}
