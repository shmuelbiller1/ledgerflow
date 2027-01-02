/**
 * Recording wrapper for tests only (spec "Declared effects and verification").
 * It records every table read/write and outside service call an action makes and fails with
 * effects-exceeded when a touch is not declared.
 */
import type { ActionDeclaration } from '../../areas/platform/domain/authz/definition';

export class EffectsExceededError extends Error {
  readonly code = 'effects-exceeded';
  readonly touch: string;

  constructor(touch: string, actionId?: string) {
    super(`effects-exceeded: ${touch}${actionId ? ` was not declared by ${actionId}` : ' was not declared'}`);
    this.name = 'EffectsExceededError';
    this.touch = touch;
  }
}

export interface RecordingTargets {
  db: {
    collection(name: string): {
      doc(id: string): { get(): Promise<unknown>; set?(data: unknown): Promise<unknown> };
      add?(data: unknown): Promise<unknown>;
      where?(...args: unknown[]): unknown;
    };
  };
  stripe?: { constructEvent?: (...args: unknown[]) => unknown; createTransfer?: (...args: unknown[]) => Promise<unknown>; createCheckoutSession?: (...args: unknown[]) => Promise<unknown> };
  email?: { send?: (...args: unknown[]) => Promise<unknown> };
  fetch?: (...args: unknown[]) => Promise<unknown>;
}

export interface RecordedTouch {
  kind: 'read' | 'write' | 'external';
  target: string;
}

export interface RecordingWrapper {
  targets: RecordingTargets;
  touches: RecordedTouch[];
  assertDeclared(declaration: Pick<ActionDeclaration, 'id' | 'effects'>): void;
}

const OUTSIDE_PORT: Record<string, string> = {
  stripe: 'stripe',
  plaid: 'plaid',
  email: 'email',
  quickbooks: 'quickbooks',
  composio: 'composio',
  llm: 'llm',
  http: 'webhook_out',
};

/** Wrap db/provider targets, record touches, and check them against one declaration's effects. */
export function createRecordingWrapper(targets: RecordingTargets): RecordingWrapper {
  const touches: RecordedTouch[] = [];
  const note = (kind: RecordedTouch['kind'], target: string) => { touches.push({ kind, target }); };

  const wrappedDb: RecordingTargets['db'] = {
    collection(name: string) {
      return {
        doc(id: string) {
          return {
            async get() {
              note('read', name);
              const real = targets.db.collection(name).doc(id);
              return real.get();
            },
            async set(data: unknown) {
              note('write', name);
              const real = targets.db.collection(name).doc(id);
              if (real.set) return real.set(data);
              return undefined;
            },
          };
        },
        async add(data: unknown) {
          note('write', name);
          const real = targets.db.collection(name);
          if (real.add) return real.add(data);
          return undefined;
        },
      };
    },
  };

  const wrapProvider = <T extends object>(name: string, provider: T | undefined): T | undefined => {
    if (!provider) return undefined;
    const wrapped: Record<string, unknown> = {};
    for (const key of Object.keys(provider)) {
      const value = (provider as Record<string, unknown>)[key];
      if (typeof value !== 'function') continue;
      wrapped[key] = (...args: unknown[]) => {
        note('external', OUTSIDE_PORT[name] ?? name);
        return value.apply(provider, args);
      };
    }
    return wrapped as T;
  };

  const fetchWrapped = targets.fetch
    ? (...args: unknown[]) => {
      note('external', 'http');
      return (targets.fetch as (...a: unknown[]) => Promise<unknown>)(...args);
    }
    : undefined;

  return {
    targets: {
      db: wrappedDb,
      ...(targets.stripe ? { stripe: wrapProvider('stripe', targets.stripe) } : {}),
      ...(targets.email ? { email: wrapProvider('email', targets.email) } : {}),
      ...(fetchWrapped ? { fetch: fetchWrapped } : {}),
    },
    touches,
    assertDeclared(declaration) {
      const effects = declaration.effects;
      if (!effects) throw new EffectsExceededError('declared effects are missing', declaration.id);
      const reads = new Set(effects.reads);
      const writes = new Set(effects.writes);
      const external = new Set(effects.external);
      for (const touch of touches) {
        const allowed = touch.kind === 'read'
          ? reads.has(touch.target) || writes.has(touch.target)
          : touch.kind === 'write'
            ? writes.has(touch.target)
            : external.has(touch.target as typeof effects.external[number]);
        if (!allowed) throw new EffectsExceededError(`${touch.kind}:${touch.target}`, declaration.id);
      }
    },
  };
}
