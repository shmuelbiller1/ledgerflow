/**
 * Routes declare their action with door(). A final gate refuses any matched route whose layer
 * carries no action or public marker with ACTION_UNDECLARED. Phase 0 ships door() and the gate;
 * routes move onto it in phase 2.
 */
import type express from 'express';
import { getDb } from '../../../../server/db/firestore';
import type { ActionId, AuthzRequest, Principal, TargetRef } from '../../domain/authz/types';
import { systemRuntime } from '../systemRuntime';
import { decide } from './decide';

export const AUTHZ_DOOR = Symbol('ledgerflow.authzDoor');

export type DoorMethod = 'get' | 'post' | 'put' | 'patch' | 'delete' | 'head' | 'options';

export interface DoorSpec {
  action?: ActionId;
  public?: true;
  target?: (req: express.Request) => Promise<TargetRef | undefined> | TargetRef | undefined;
  fields?: (req: express.Request) => string[] | undefined;
  facts?: (req: express.Request) => Record<string, unknown> | undefined;
}

interface DoorCarrier extends express.Request {
  authzPrincipal?: Principal;
  authzWorkspaceId?: string | null;
  authzDb?: Parameters<typeof decide>[1]['db'];
  authzRuntime?: Parameters<typeof decide>[1]['runtime'];
  authzNow?: number;
}

interface DoorMarker {
  method: string;
  path: string;
  spec: DoorSpec;
}

interface RouteLayer {
  route?: { path: unknown; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> };
  handle?: { stack?: RouteLayer[] };
}

function isMarked(handle: unknown): boolean {
  return typeof handle === 'function' && Boolean((handle as unknown as Record<symbol, unknown>)[AUTHZ_DOOR]);
}

function workspaceFromRequest(req: DoorCarrier): string | null {
  if (req.authzWorkspaceId !== undefined) return req.authzWorkspaceId;
  const params = (req.params ?? {}) as Record<string, unknown>;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const value = params.workspaceId ?? body.workspaceId;
  return typeof value === 'string' && value ? value : null;
}

/**
 * Register a route with its declared action or public marker. With an action, the authorization
 * check runs before the handler; with public it carries the public marker.
 */
export function door(
  router: express.Router,
  method: DoorMethod,
  path: string,
  spec: DoorSpec,
  handler: express.RequestHandler,
): void {
  const hasAction = typeof spec.action === 'string' && spec.action.length > 0;
  if (hasAction === (spec.public === true)) {
    throw new Error(`door(${method} ${path}) needs exactly one of action or public`);
  }
  const marker: DoorMarker = { method: method.toUpperCase(), path, spec };
  const wrapped: express.RequestHandler = (req, res, next) => {
    if (spec.public) {
      void Promise.resolve(handler(req, res, next)).catch(next);
      return;
    }
    void (async () => {
      const carrier = req as DoorCarrier;
      const principal: Principal = carrier.authzPrincipal ?? {
        kind: 'anonymous', id: 'anonymous', credentialId: 'anonymous', credentialIssuedAt: 0,
        assurance: { aal: 'none' },
      };
      if (!carrier.authzPrincipal) {
        res.status(401).json({ error: 'Authentication required', code: 'UNAUTHENTICATED' });
        return;
      }
      const request: AuthzRequest = {
        action: spec.action!,
        principal,
        workspaceId: workspaceFromRequest(carrier),
        ...(spec.target ? { target: await spec.target(req) } : {}),
        ...(spec.fields ? { fields: spec.fields(req) } : {}),
        ...(spec.facts ? { facts: spec.facts(req) } : {}),
      };
      const decision = await decide(request, {
        db: carrier.authzDb ?? getDb(),
        runtime: carrier.authzRuntime ?? systemRuntime,
        ...(carrier.authzNow !== undefined ? { now: carrier.authzNow } : {}),
        door: `route:${marker.method} ${marker.path}`,
      });
      if (!decision.allow) {
        res.status(decision.status).json({ error: decision.reason, code: decision.code });
        return;
      }
      res.locals.authzDecision = decision;
      await handler(req, res, next);
    })().catch(next);
  };
  Object.defineProperty(wrapped, AUTHZ_DOOR, { value: marker });
  (router[method] as (path: string, ...handlers: express.RequestHandler[]) => unknown).call(router, path, wrapped);
}

function routerStackOf(app: express.Express): RouteLayer[] {
  const holder = app as unknown as { router?: { stack?: RouteLayer[] }; _router?: { stack?: RouteLayer[] } };
  return (holder.router ?? holder._router)?.stack ?? [];
}

function routeNames(route: NonNullable<RouteLayer['route']>): string[] {
  const paths = Array.isArray(route.path) ? route.path : [route.path];
  const methods = Object.keys(route.methods).filter(m => route.methods[m]);
  return methods.flatMap(method => paths.map(p => `${method.toUpperCase()} ${String(p)}`));
}

/** Every route whose layer carries no door() marker. Used by the boot check. */
export function findUndeclaredRoutes(app: express.Express): string[] {
  const undeclared: string[] = [];
  const walk = (stack: RouteLayer[]) => {
    for (const layer of stack) {
      if (layer.route) {
        if (layer.route.stack.some(entry => !isMarked(entry.handle))) {
          undeclared.push(...routeNames(layer.route));
        }
      } else if (layer.handle?.stack) {
        walk(layer.handle.stack);
      }
    }
  };
  walk(routerStackOf(app));
  return undeclared.sort((a, b) => a.localeCompare(b));
}

/** Wrap every unmarked matched route so it refuses with ACTION_UNDECLARED at run time. */
export function installAuthzGate(app: express.Express): void {
  const refuse: express.RequestHandler = (_req, res) => {
    res.status(403).json({ error: 'This route has no declared action', code: 'ACTION_UNDECLARED' });
  };
  const walk = (stack: RouteLayer[]) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const entry of layer.route.stack) {
          if (typeof entry.handle === 'function' && !isMarked(entry.handle)) entry.handle = refuse;
        }
      } else if (layer.handle?.stack) {
        walk(layer.handle.stack);
      }
    }
  };
  walk(routerStackOf(app));
}
