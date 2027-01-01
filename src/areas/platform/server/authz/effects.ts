/**
 * Runtime declared-effects guard for REST route doors (phase 2).
 *
 * A door that declares effects runs its handler inside an AsyncLocalStorage context. The database
 * returned by getDb() and the provider adapters consult that context: a table read, table write,
 * ledger write, money-out call, outside call, approval or emit that the action did not declare is
 * an effects-exceeded event. In shadow/warn mode it is recorded only; in enforce mode the request
 * is refused through the same AuthzRefusal path as every other authz refusal.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Firestore } from '../../../../server/db/firestore';
import type { ActionDeclaration, ActionEffects } from '../../domain/authz/definition';
import { refusal, type ActionId } from '../../domain/authz/types';
import { authzMode } from './modes';
import { AuthzRefusal } from './errors';
import { systemRuntime } from '../systemRuntime';

export type EffectTouchKind = 'read' | 'write' | 'ledger' | 'external' | 'money_out' | 'approval' | 'emit';

export interface EffectTouch {
  kind: EffectTouchKind;
  target: string;
}

export interface EffectsContext {
  declaration: Pick<ActionDeclaration, 'id' | 'effects'>;
  action: ActionId;
  door: string;
  workspaceId: string | null;
  principalId: string;
  db: Firestore;
  now?: number;
  reported?: Set<string>;
}

const storage = new AsyncLocalStorage<EffectsContext>();

const LEDGER_TABLES = new Set(['transactions', 'journalEntries']);
const PORT_NAMES: Record<string, string> = {
  stripe: 'stripe', plaid: 'plaid', email: 'email', quickbooks: 'quickbooks',
  composio: 'composio', llm: 'llm', http: 'webhook_out', fetch: 'webhook_out',
  webhook_out: 'webhook_out',
};

/** Normalize the mode name: off disables the guard, warn and shadow record only, enforce refuses. */
export function routeEffectsMode(): 'off' | 'warn' | 'enforce' {
  const mode = authzMode('routes');
  if (mode === 'off') return 'off';
  return mode === 'enforce' ? 'enforce' : 'warn';
}

function allowedByEffects(effects: ActionEffects, touch: EffectTouch): boolean {
  switch (touch.kind) {
    case 'read':
      return effects.reads.includes(touch.target) || effects.writes.includes(touch.target);
    case 'write':
      return effects.writes.includes(touch.target);
    case 'ledger':
      return effects.ledger !== 'none' && effects.writes.includes(touch.target);
    case 'external':
      return effects.external.includes((PORT_NAMES[touch.target] ?? touch.target) as ActionEffects['external'][number]);
    case 'money_out':
      return effects.moneyOut === true;
    case 'approval':
      return (effects.approvals ?? []).includes(touch.target as NonNullable<ActionEffects['approvals']>[number]);
    case 'emit':
      return effects.emits.includes(touch.target);
  }
}

/** The first reason a touch is not covered by the action's declared effects, or undefined. */
export function effectExceededReason(declaration: Pick<ActionDeclaration, 'id' | 'effects'>, touch: EffectTouch): string | undefined {
  if (!declaration.effects) return `Action ${declaration.id} has no declared effects`;
  if (allowedByEffects(declaration.effects, touch)) return undefined;
  return `${touch.kind}:${touch.target} was not declared by ${declaration.id}`;
}

/** Run a handler with its route's declared effects context. No context when effects are absent or off. */
export async function withRouteEffects<T>(
  declaration: Pick<ActionDeclaration, 'id' | 'effects'> | undefined,
  context: Omit<EffectsContext, 'declaration'>,
  handler: () => Promise<T> | T,
): Promise<T> {
  if (!declaration?.effects || routeEffectsMode() === 'off') return await handler();
  return await storage.run({ ...context, declaration }, async () => await handler());
}

export function activeEffectsContext(): EffectsContext | undefined {
  return storage.getStore();
}

async function recordEffectsExceeded(context: EffectsContext, touch: EffectTouch, reason: string): Promise<AuthzRefusal> {
  const at = context.now ?? systemRuntime.clock.now();
  const row = {
    kind: 'effects_exceeded',
    action: context.action,
    door: context.door,
    workspaceId: context.workspaceId,
    principalId: context.principalId,
    touch,
    reason,
    at,
  };
  try {
    await context.db.collection('authorityEvents').add(row);
  } catch {
    // A logging failure never hides the refusal or changes the handler's effects.
  }
  const decision = refusal(context.action, 'effects-exceeded', `effects-exceeded: ${reason}`, 500);
  if (routeEffectsMode() !== 'enforce') {
    try {
      await context.db.collection('authzDecisions').add({
        ...row,
        allowed: false,
        code: 'EFFECT_UNDECLARED',
        expiresAt: at + 90 * 24 * 60 * 60 * 1000,
      });
    } catch {
      // Shadow recording is best effort, like authzDecisions logging.
    }
  }
  return new AuthzRefusal(decision);
}

async function enforceTouch(touch: EffectTouch): Promise<void> {
  const context = storage.getStore();
  if (!context) return;
  const reason = effectExceededReason(context.declaration, touch);
  if (!reason) return;
  const key = `${touch.kind}:${touch.target}`;
  context.reported ??= new Set();
  if (context.reported.has(key)) {
    if (routeEffectsMode() === 'enforce') {
      throw new AuthzRefusal(refusal(context.action, 'effects-exceeded', `effects-exceeded: ${reason}`, 500));
    }
    return;
  }
  context.reported.add(key);
  const error = await recordEffectsExceeded(context, touch, reason);
  if (routeEffectsMode() === 'enforce') throw error;
}

/** Report a touch from a synchronous call site. Throws only in enforce mode. */
export function reportEffect(touch: EffectTouch): void {
  const context = storage.getStore();
  if (!context) return;
  const reason = effectExceededReason(context.declaration, touch);
  if (!reason) return;
  const key = `${touch.kind}:${touch.target}`;
  context.reported ??= new Set();
  if (!context.reported.has(key)) {
    context.reported.add(key);
    void recordEffectsExceeded(context, touch, reason).catch(() => undefined);
  }
  if (routeEffectsMode() === 'enforce') {
    const decision = refusal(context.action, 'effects-exceeded', `effects-exceeded: ${reason}`, 500);
    throw new AuthzRefusal(decision);
  }
}

/** Async touch check for wrappers around database and provider calls. */
export async function assertRouteEffect(touch: EffectTouch): Promise<void> {
  await enforceTouch(touch);
}

function writeTouches(collection: string, data: unknown): EffectTouch[] {
  const touches: EffectTouch[] = [{ kind: 'write', target: collection }];
  if (LEDGER_TABLES.has(collection)) touches.push({ kind: 'ledger', target: collection });
  if (collection === 'outboxEvents') {
    const type = data && typeof data === 'object' ? (data as Record<string, unknown>).type : undefined;
    touches.push({ kind: 'emit', target: typeof type === 'string' && type ? type : 'unknown' });
  }
  if (/approvals?$/i.test(collection)) {
    touches.push({ kind: 'approval', target: /named/i.test(collection) ? 'named_workspace' : 'invoice_approval' });
  }
  return touches;
}

async function checkWrites(collection: string, data: unknown): Promise<void> {
  for (const touch of writeTouches(collection, data)) await assertRouteEffect(touch);
}

function reportWrites(collection: string, data: unknown): void {
  for (const touch of writeTouches(collection, data)) reportEffect(touch);
}

function wrapQuery(name: string, query: object): object {
  return new Proxy(query, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      if (prop === 'get' || prop === 'stream') {
        return (...args: unknown[]) => {
          reportEffect({ kind: 'read', target: name });
          return value.apply(target, args);
        };
      }
      if (prop === 'count') {
        return (...args: unknown[]) => {
          const aggregate = value.apply(target, args) as object;
          return wrapQuery(name, aggregate);
        };
      }
      return (...args: unknown[]) => {
        const result = value.apply(target, args);
        return result && typeof result === 'object' ? wrapQuery(name, result as object) : result;
      };
    },
  });
}

function wrapDocument(name: string, ref: object): object {
  return new Proxy(ref, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      if (prop === 'get') {
        return async (...args: unknown[]) => {
          await assertRouteEffect({ kind: 'read', target: name });
          return await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        };
      }
      if (['set', 'update', 'create', 'delete'].includes(String(prop))) {
        return async (...args: unknown[]) => {
          await checkWrites(name, args[0]);
          return await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        };
      }
      return value.bind(target);
    },
  });
}

function wrapCollection(name: string, collection: object): object {
  return new Proxy(collection, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      if (prop === 'doc') {
        return (...args: unknown[]) => wrapDocument(name, (value as (...a: unknown[]) => object).apply(target, args));
      }
      if (prop === 'add') {
        return async (...args: unknown[]) => {
          await checkWrites(name, args[0]);
          return await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        };
      }
      if (prop === 'get' || prop === 'stream') {
        return (...args: unknown[]) => {
          reportEffect({ kind: 'read', target: name });
          return value.apply(target, args);
        };
      }
      return (...args: unknown[]) => {
        const result = value.apply(target, args);
        return result && typeof result === 'object' ? wrapQuery(name, result as object) : result;
      };
    },
  });
}

function wrapTransaction(tx: object): object {
  return new Proxy(tx, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      if (prop === 'get' || prop === 'getAll') {
        return (...args: unknown[]) => {
          const refs = prop === 'get' ? [args[0]] : args;
          for (const ref of refs) {
            const name = collectionOfRef(ref);
            if (name) reportEffect({ kind: 'read', target: name });
          }
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      if (['set', 'update', 'create', 'delete'].includes(String(prop))) {
        return (...args: unknown[]) => {
          const name = collectionOfRef(args[0]);
          if (name) reportWrites(name, prop === 'set' || prop === 'create' ? args[1] : undefined);
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      return value.bind(target);
    },
  });
}

function collectionOfRef(ref: unknown): string | undefined {
  if (!ref || typeof ref !== 'object') return undefined;
  const record = ref as { parent?: { id?: unknown }; collectionId?: unknown; path?: unknown };
  if (typeof record.parent?.id === 'string') return record.parent.id;
  if (typeof record.collectionId === 'string') return record.collectionId;
  if (typeof record.path === 'string') return record.path.split('/')[0];
  return undefined;
}

function wrapBatch(batch: object): object {
  return new Proxy(batch, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      if (['set', 'update', 'create', 'delete'].includes(String(prop))) {
        return (...args: unknown[]) => {
          const name = collectionOfRef(args[0]);
          if (name) reportWrites(name, prop === 'set' || prop === 'create' ? args[1] : undefined);
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      return value.bind(target);
    },
  });
}

/**
 * Wrap a Firestore handle for the active route effects context. With no context (or in off mode)
 * the original handle is returned unchanged, so the cost outside routes is one store lookup in getDb().
 */
export function guardEffectsDb(db: Firestore): Firestore {
  const context = storage.getStore();
  if (!context || routeEffectsMode() === 'off') return db;
  return new Proxy(db, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      if (prop === 'collection') {
        return (name: string) => wrapCollection(name, (value as (name: string) => object).call(target, name));
      }
      if (prop === 'getAll') {
        return async (...args: unknown[]) => {
          for (const ref of args) {
            const name = collectionOfRef(ref);
            if (name) await assertRouteEffect({ kind: 'read', target: name });
          }
          return await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        };
      }
      if (prop === 'runTransaction') {
        return (fn: (tx: object) => Promise<unknown>, options?: unknown) =>
          (value as (fn: (tx: object) => Promise<unknown>, options?: unknown) => Promise<unknown>).call(
            target,
            (tx: object) => fn(wrapTransaction(tx)),
            options,
          );
      }
      if (prop === 'batch') {
        return () => wrapBatch((value as () => object).call(target));
      }
      return value.bind(target);
    },
  });
}

/** Wrap a Stripe client so an outside call or a transfer is checked against the route's effects. */
export function guardEffectsStripe<T extends object>(stripe: T): T {
  if (!storage.getStore() || routeEffectsMode() === 'off') return stripe;
  const wrapObject = (target: object, path: string[]): object => new Proxy(target, {
    get(obj, prop, receiver) {
      const value = Reflect.get(obj, prop, receiver);
      if (typeof value !== 'function') {
        if (value && typeof value === 'object' && !Array.isArray(value)) return wrapObject(value, [...path, String(prop)]);
        return value;
      }
      return (...args: unknown[]) => {
        const method = [...path, String(prop)].join('.');
        reportEffect({ kind: 'external', target: 'stripe' });
        if (/transfer/i.test(method) && /create/i.test(method)) {
          reportEffect({ kind: 'money_out', target: 'stripe' });
        }
        return (value as (...a: unknown[]) => unknown).apply(obj, args);
      };
    },
  });
  return wrapObject(stripe, []) as T;
}

/** Mark an email delivery as an outside call. */
export function guardEffectsEmail<T>(send: () => Promise<T>): Promise<T> {
  return assertRouteEffect({ kind: 'external', target: 'email' }).then(send);
}
