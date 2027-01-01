/**
 * Production wiring for the authz Runtime. Time is read here, outside the authz folders, so the
 * authz folders can keep the rule that forbids Date.now(). Ports are wired by later phases; an
 * unconfigured port refuses loudly instead of guessing.
 */
import { randomUUID } from 'node:crypto';
import type { EmailPort, HttpPort, LlmPort, PlaidPort, Runtime, StripePort } from '../domain/authz/runtimePorts';
import { createRuntime } from './authz/runtime';

function unconfigured(port: string): never {
  throw Object.assign(new Error(`Authz ${port} port is not configured`), { code: 'PORT_NOT_CONFIGURED' });
}

const systemClock = Object.freeze({ now: () => Date.now() });
const systemIds = Object.freeze({ next: (prefix: string) => `${prefix}_${randomUUID()}` });

const stripePort: StripePort = {
  constructEvent: () => unconfigured('stripe'),
  createTransfer: async () => unconfigured('stripe'),
  createCheckoutSession: async () => unconfigured('stripe'),
};
const plaidPort: PlaidPort = {
  verifyWebhook: () => unconfigured('plaid'),
  syncTransactions: async () => unconfigured('plaid'),
};
const emailPort: EmailPort = { send: async () => unconfigured('email') };
const llmPort: LlmPort = { generate: async () => unconfigured('llm') };
const httpPort: HttpPort = { request: async () => unconfigured('http') };

export function createSystemRuntime(overrides: Partial<Runtime> = {}): Runtime {
  return createRuntime({
    clock: systemClock,
    ids: systemIds,
    stripe: stripePort,
    plaid: plaidPort,
    email: emailPort,
    llm: llmPort,
    http: httpPort,
    ...overrides,
  });
}

export const systemRuntime: Runtime = createSystemRuntime();
