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
  /** Set once a write or money transfer has started, so a money run is never stopped halfway. */
  writeStarted?: boolean;
}

const storage = new AsyncLocalStorage<EffectsContext>();

const LEDGER_TABLES = new Set(['transactions', 'journalEntries']);
const WRITE_PROPS = new Set(['set', 'update', 'create', 'delete']);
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
    case 'external': {
      const provider = (PORT_NAMES[touch.target] ?? touch.target) as ActionEffects['external'][number];
      // Generic HTTP transport under a declared provider (email, Stripe, exchange rate) is covered
      // when the action declares an external effect. A call with no declared external at all is
      // refused in enforce.
      if (touch.target === 'http') return effects.external.includes(provider) || effects.external.length > 0;
      return effects.external.includes(provider);
    }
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
  if (!declaration?.effects) return await handler();
  // The context also scopes the request database, even when the guard is off.
  return await storage.run({ ...context, declaration }, async () => await handler());
}

export function activeEffectsContext(): EffectsContext | undefined {
  return storage.getStore();
}

function effectsRefusal(context: EffectsContext, reason: string): AuthzRefusal {
  return new AuthzRefusal(refusal(context.action, 'effects-exceeded', `effects-exceeded: ${reason}`, 500));
}

async function recordEffectsExceeded(context: EffectsContext, touch: EffectTouch, reason: string, recordDecision: boolean): Promise<boolean> {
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
    // Best-effort audit recording: a logging failure never hides the refusal or changes route effects.
    return false;
  }
  if (recordDecision) {
    try {
      await context.db.collection('authzDecisions').add({
        ...row,
        allowed: false,
        code: 'EFFECT_UNDECLARED',
        expiresAt: at + 90 * 24 * 60 * 60 * 1000,
      });
    } catch {
      // Best-effort shadow recording, like authzDecisions logging.
      return true;
    }
  }
  return true;
}

/** Money routes refuse before the first write; after it starts, an undeclared touch is recorded only. */
function recordOnlyAfterWrite(context: EffectsContext, mode: 'off' | 'warn' | 'enforce'): boolean {
  return mode === 'enforce' && context.declaration.effects?.moneyOut === true && context.writeStarted === true;
}

function markWriteStarted(): void {
  const context = storage.getStore();
  if (context) context.writeStarted = true;
}

interface UndeclaredTouch {
  context: EffectsContext;
  reason: string;
  first: boolean;
}

/** First occurrence of an undeclared touch in the active route context, or undefined when allowed. */
function undeclaredTouch(touch: EffectTouch): UndeclaredTouch | undefined {
  const context = storage.getStore();
  if (!context) return undefined;
  const reason = effectExceededReason(context.declaration, touch);
  if (!reason) return undefined;
  const key = `${touch.kind}:${touch.target}`;
  context.reported ??= new Set();
  const first = !context.reported.has(key);
  if (first) context.reported.add(key);
  return { context, reason, first };
}

async function enforceTouch(touch: EffectTouch): Promise<void> {
  const mode = routeEffectsMode();
  try {
    const found = undeclaredTouch(touch);
    if (!found) return;
    const recordOnly = recordOnlyAfterWrite(found.context, mode);
    if (found.first) await recordEffectsExceeded(found.context, touch, found.reason, mode !== 'enforce' || recordOnly);
    if (mode === 'enforce' && !recordOnly) throw effectsRefusal(found.context, found.reason);
  } catch (error) {
    // Shadow and warn never change how the route runs, even if the guard itself faults.
    if (mode === 'enforce') throw error;
  }
}

/** Report a touch from a synchronous call site. Throws only in enforce mode. */
export function reportEffect(touch: EffectTouch): void {
  const mode = routeEffectsMode();
  try {
    const found = undeclaredTouch(touch);
    if (!found) return;
    const recordOnly = recordOnlyAfterWrite(found.context, mode);
    if (found.first) void recordEffectsExceeded(found.context, touch, found.reason, mode !== 'enforce' || recordOnly).catch(() => undefined);
    if (mode === 'enforce' && !recordOnly) throw effectsRefusal(found.context, found.reason);
  } catch (error) {
    if (mode === 'enforce') throw error;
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

type ProxyMethod = (value: (...args: unknown[]) => unknown, prop: string, target: object) => ((...args: unknown[]) => unknown) | undefined;
type ProxyObject = (value: object, prop: string) => object;

/** Proxy a handle so its methods and, optionally, nested objects are wrapped; other values pass through. */
function methodProxy<T extends object>(target: T, wrapMethod: ProxyMethod, wrapObject?: ProxyObject): T {
  return new Proxy(target, {
    get(obj, prop, receiver) {
      const value = Reflect.get(obj, prop, receiver);
      if (typeof value === 'function') {
        const replacement = wrapMethod(value as (...args: unknown[]) => unknown, String(prop), obj);
        return replacement ?? value.bind(obj);
      }
      if (wrapObject && value && typeof value === 'object' && !Array.isArray(value)) {
        return wrapObject(value, String(prop));
      }
      return value;
    },
  }) as T;
}

function asyncWriteCall(name: string, target: object, value: (...args: unknown[]) => unknown): (...args: unknown[]) => Promise<unknown> {
  return async (...args: unknown[]) => {
    await checkWrites(name, args[0]);
    markWriteStarted();
    return await value.apply(target, args);
  };
}

function reportRefWrite(target: object, value: (...args: unknown[]) => unknown, prop: string, args: unknown[]): unknown {
  const name = collectionOfRef(args[0]);
  if (name) reportWrites(name, prop === 'set' || prop === 'create' ? args[1] : undefined);
  markWriteStarted();
  return value.apply(target, args);
}

function readWrapper(name: string, target: object, value: (...args: unknown[]) => unknown, wrap: (result: object) => object) {
  return (...args: unknown[]) => {
    const result = value.apply(target, args);
    return result && typeof result === 'object' ? wrap(result as object) : result;
  };
}

function wrapQuery(name: string, query: object): object {
  return methodProxy(query, (value, prop, target) => {
    if (prop === 'get' || prop === 'stream') {
      return (...args: unknown[]) => {
        reportEffect({ kind: 'read', target: name });
        return value.apply(target, args);
      };
    }
    if (prop === 'count') return readWrapper(name, target, value, aggregate => wrapQuery(name, aggregate));
    return readWrapper(name, target, value, result => wrapQuery(name, result));
  });
}

function wrapDocument(name: string, ref: object): object {
  return methodProxy(ref, (value, prop, target) => {
    if (prop === 'get') {
      return async (...args: unknown[]) => {
        await assertRouteEffect({ kind: 'read', target: name });
        return await value.apply(target, args);
      };
    }
    if (WRITE_PROPS.has(prop)) return asyncWriteCall(name, target, value);
    return undefined;
  });
}

function wrapCollection(name: string, collection: object): object {
  return methodProxy(collection, (value, prop, target) => {
    if (prop === 'doc') return (...args: unknown[]) => wrapDocument(name, value.apply(target, args) as object);
    if (prop === 'add') return asyncWriteCall(name, target, value);
    if (prop === 'get' || prop === 'stream') {
      return (...args: unknown[]) => {
        reportEffect({ kind: 'read', target: name });
        return value.apply(target, args);
      };
    }
    return readWrapper(name, target, value, result => wrapQuery(name, result));
  });
}

function wrapTransaction(tx: object): object {
  return methodProxy(tx, (value, prop, target) => {
    if (prop === 'get' || prop === 'getAll') {
      return (...args: unknown[]) => {
        const refs = prop === 'get' ? [args[0]] : args;
        for (const ref of refs) {
          const name = collectionOfRef(ref);
          if (name) reportEffect({ kind: 'read', target: name });
        }
        return value.apply(target, args);
      };
    }
    if (WRITE_PROPS.has(prop)) return (...args: unknown[]) => reportRefWrite(target, value, prop, args);
    return undefined;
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
  return methodProxy(batch, (value, prop, target) =>
    WRITE_PROPS.has(prop) ? (...args: unknown[]) => reportRefWrite(target, value, prop, args) : undefined);
}

/**
 * Wrap a Firestore handle for the active route effects context. With no context (or in off mode)
 * the original handle is returned unchanged, so the cost outside routes is one store lookup in getDb().
 */
export function guardEffectsDb(db: Firestore): Firestore {
  const context = storage.getStore();
  if (!context || routeEffectsMode() === 'off') return db;
  return methodProxy(db, (value, prop, target) => {
    if (prop === 'collection') return ((name: string) => wrapCollection(name, (value as (name: string) => object).call(target, name))) as (...args: unknown[]) => unknown;
    if (prop === 'getAll') {
      return async (...args: unknown[]) => {
        for (const ref of args) {
          const name = collectionOfRef(ref);
          if (name) await assertRouteEffect({ kind: 'read', target: name });
        }
        return await value.apply(target, args);
      };
    }
    if (prop === 'runTransaction') {
      return ((fn: (tx: object) => Promise<unknown>, options?: unknown) =>
        (value as (fn: (tx: object) => Promise<unknown>, options?: unknown) => Promise<unknown>).call(
          target,
          (tx: object) => fn(wrapTransaction(tx)),
          options,
        )) as (...args: unknown[]) => unknown;
    }
    if (prop === 'batch') return () => wrapBatch((value as () => object).call(target));
    return undefined;
  });
}

/** Wrap a Stripe client so an outside call or a transfer is checked against the route's effects. */
export function guardEffectsStripe<T extends object>(stripe: T): T {
  if (!storage.getStore() || routeEffectsMode() === 'off') return stripe;
  const wrapObject = (target: object, path: string[]): object => methodProxy(target, (value, prop) => {
    const method = [...path, prop].join('.');
    return (...args: unknown[]) => {
      const transfer = /transfer/i.test(method) && /create/i.test(method);
      reportEffect({ kind: 'external', target: 'stripe' });
      if (transfer) reportEffect({ kind: 'money_out', target: 'stripe' });
      if (transfer) markWriteStarted();
      return value.apply(target, args);
    };
  }, (value, prop) => wrapObject(value, [...path, prop]));
  return wrapObject(stripe, []) as T;
}

/** Mark an email delivery as an outside call. */
export function guardEffectsEmail<T>(send: () => Promise<T>): Promise<T> {
  return assertRouteEffect({ kind: 'external', target: 'email' }).then(send);
}

/** Wrap a Plaid, LLM or HTTP client so every outside call is checked against declared external effects. */
function guardEffectsClient<T extends object>(client: T, port: 'plaid' | 'llm'): T {
  if (!storage.getStore() || routeEffectsMode() === 'off') return client;
  const wrapObject = (target: object, path: string[]): object => methodProxy(target, (value, prop) => {
    const method = [...path, prop].join('.');
    if (method.length === 0) return undefined;
    return async (...args: unknown[]) => {
      await assertRouteEffect({ kind: 'external', target: port });
      return await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
    };
  }, (value, prop) => wrapObject(value, [...path, prop]));
  return wrapObject(client, []) as T;
}

/** Plaid: every provider method needs the action to declare the plaid external effect. */
export function guardEffectsPlaid<T extends object>(plaid: T): T {
  return guardEffectsClient(plaid, 'plaid');
}

/** LLM clients (Gemini, OpenAI-compatible): every model call needs the llm external effect. */
export function guardEffectsLlm<T extends object>(llm: T): T {
  return guardEffectsClient(llm, 'llm');
}

/** Generic outbound HTTP: refused in enforce when the action declares no external effect. */
export function guardEffectsHttp<T extends (...args: never[]) => unknown>(fetchImpl: T): T {
  if (!storage.getStore() || routeEffectsMode() === 'off') return fetchImpl;
  const guarded = async (...args: Parameters<T>) => {
    await assertRouteEffect({ kind: 'external', target: 'http' });
    return await fetchImpl(...args);
  };
  return guarded as unknown as T;
}
