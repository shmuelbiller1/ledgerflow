/**
 * Pure runtime and port contracts for authz (spec "Swappable clock, providers and failures").
 * Time comes from the clock; adapters live in server code and fakes live in src/tests/fakes.
 */

export interface Clock {
  /** Epoch milliseconds. */
  now(): number;
}

export interface IdGenerator {
  next(prefix: string): string;
}

export interface StripePort {
  constructEvent(payload: string | Buffer, signature: string, secret: string): unknown;
  createTransfer?(params: Record<string, unknown>): Promise<{ id: string }>;
  createCheckoutSession?(params: Record<string, unknown>): Promise<{ id: string; url?: string }>;
}

export interface PlaidPort {
  verifyWebhook?(body: unknown, headers: Record<string, string | string[] | undefined>): boolean;
  syncTransactions?(itemId: string): Promise<unknown>;
}

export interface EmailPort {
  send(message: { to: string; subject: string; text?: string; html?: string }): Promise<{ id: string }>;
}

export interface LlmPort {
  generate?(request: Record<string, unknown>): Promise<unknown>;
}

export interface HttpPort {
  request(input: { url: string; method: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; body: string }>;
}

export type PortName = 'stripe' | 'plaid' | 'email' | 'llm' | 'http';

export interface FaultPlan {
  /** Fail or time out the Nth call to a port. Tests only. */
  failOnCall?: { port: PortName; call: number; mode: 'fail' | 'timeout' };
  /** Deliver a webhook event twice. Tests only. */
  deliveredTwice?: string[];
  /** Deliver a webhook event out of order. Tests only. */
  reorder?: string[];
  /** Stop after the provider call, before the commit. Tests only. */
  crashAfter?: { port: PortName; call: number };
  /** Move the clock by this many milliseconds. Tests only. */
  moveClockMs?: number;
}

export interface Runtime {
  clock: Clock;
  ids: IdGenerator;
  stripe: StripePort;
  plaid: PlaidPort;
  email: EmailPort;
  llm: LlmPort;
  http: HttpPort;
  /** Tests only. */
  faults?: FaultPlan;
}

export const DAY_MS = 24 * 60 * 60 * 1000;
export const AUTHZ_DECISIONS_RETENTION_DAYS = 90;
