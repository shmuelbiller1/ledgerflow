import type {
  Clock, EmailPort, FaultPlan, HttpPort, IdGenerator, LlmPort, PlaidPort, Runtime, StripePort,
} from '../../domain/authz/runtimePorts';

export interface RuntimeParts {
  clock: Clock;
  ids: IdGenerator;
  stripe: StripePort;
  plaid: PlaidPort;
  email: EmailPort;
  llm: LlmPort;
  http: HttpPort;
  faults?: FaultPlan;
}

/** Build a frozen Runtime from explicit clocks and ports. No wall clock is read here. */
export function createRuntime(parts: RuntimeParts): Runtime {
  if (!parts || typeof parts.clock?.now !== 'function') throw new Error('Runtime requires a clock');
  if (typeof parts.ids?.next !== 'function') throw new Error('Runtime requires an id generator');
  for (const port of ['stripe', 'plaid', 'email', 'llm', 'http'] as const) {
    const value = parts[port];
    if (!value || typeof value !== 'object') throw new Error(`Runtime requires the ${port} port`);
  }
  return Object.freeze({ ...parts });
}

/** A copy of the runtime with another clock (tests and fault plans). */
export function withClock(runtime: Runtime, clock: Clock): Runtime {
  return Object.freeze({ ...runtime, clock });
}
