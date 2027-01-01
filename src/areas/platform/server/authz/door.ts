/**
 * Routes declare their action with door(). A final gate refuses any matched route whose layer
 * carries no action or public marker with ACTION_UNDECLARED.
 *
 * Phase 2: door() runs in the AUTHZ_MODE_ROUTES switch (shadow by default lets the old guard
 * decide and records disagreements; enforce answers the authz refusal), loads record targets
 * through the workspace-scoped route target loader, and runs the handler inside the declared
 * effects guard so an undeclared read, write, ledger write, money-out, outside call, approval or
 * emit becomes an effects-exceeded refusal (or a shadow record).
 */
import type express from 'express';
import { getDb } from '../../../../server/db/firestore';
import type { ActionDeclaration } from '../../domain/authz/definition';
import type { ActionId, AuthzRequest, Decision, Principal, TargetRef } from '../../domain/authz/types';
import { systemRuntime } from '../systemRuntime';
import { recordAuthzDecision } from './audit';
import { getDeclaredAction } from './declarations';
import { decide } from './decide';
import { withRouteEffects } from './effects';
import { AuthzRefusal, isAuthzRefusal } from './errors';
import { authzMode } from './modes';
import { loadRouteTarget, loadRouteTargets, type RouteTargetSpec, type RouteTargetsSpec } from './routeTarget';

export const AUTHZ_DOOR = Symbol('ledgerflow.authzDoor');

export type DoorMethod = 'get' | 'post' | 'put' | 'patch' | 'delete' | 'head' | 'options';

export interface DoorSpec {
  action?: ActionId;
  public?: true;
  /** Existing custom target resolver. Production routes use targetRecord so the loader owns the id. */
  target?: (req: express.Request) => Promise<TargetRef | undefined> | TargetRef | undefined;
  /** Workspace-scoped record target loader: reads the record and proves its workspace. */
  targetRecord?: RouteTargetSpec;
  /** Workspace-scoped loader for a route that acts on several records of one table. */
  targetRecords?: RouteTargetsSpec;
  /** Optional adapter for doors whose principal comes from something other than req.user. */
  principal?: (req: express.Request) => Promise<Principal | undefined> | Principal | undefined;
  /** Middleware that must run before the door (for example apiAuthenticate). */
  middleware?: express.RequestHandler[];
  fields?: (req: express.Request) => string[] | undefined;
  facts?: (req: express.Request) => Record<string, unknown> | undefined;
}

interface DoorCarrier extends express.Request {
  authzPrincipal?: Principal;
  authzWorkspaceId?: string | null;
  authzDb?: Parameters<typeof decide>[1]['db'];
  authzRuntime?: Parameters<typeof decide>[1]['runtime'];
  authzNow?: number;
  user?: {
    uid?: string;
    usedApiKeyId?: string;
    developerWorkspaceId?: string;
    aal?: string;
    auth_time?: number;
  };
}

interface DoorMarker {
  method: string;
  path: string;
  spec: DoorSpec;
}

/** Build the marked handler without registering it, for routes registered beside their own middleware. */
export function doorHandler(spec: DoorSpec, handler: express.RequestHandler): express.RequestHandler {
  const wrapped = buildDoorHandler({ method: '', path: '', spec }, spec, handler);
  Object.defineProperty(wrapped, AUTHZ_DOOR, { value: { method: '', path: '', spec } });
  return wrapped;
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

function principalFromRequest(req: DoorCarrier): Principal | undefined {
  if (req.authzPrincipal) return req.authzPrincipal;
  const user = req.user;
  if (!user?.uid) return undefined;
  const assurance = {
    aal: user.aal === 'aal2' ? 'aal2' as const : user.aal === 'aal1' ? 'aal1' as const : 'none' as const,
    ...(typeof user.auth_time === 'number' && user.auth_time > 0 ? { authTime: user.auth_time * 1000 } : {}),
  };
  if (user.usedApiKeyId || user.developerWorkspaceId) {
    const keyId = user.usedApiKeyId || `key:${user.uid}`;
    return {
      kind: 'api_key', id: keyId, actingFor: user.uid,
      ...(user.developerWorkspaceId ? { boundWorkspaceId: user.developerWorkspaceId } : {}),
      credentialId: keyId, credentialIssuedAt: 0, assurance: { aal: 'none' },
    };
  }
  return { kind: 'person', id: user.uid, credentialId: `session:${user.uid}`, credentialIssuedAt: 0, assurance };
}

/**
 * Register a route with its declared action or public marker. With an action, the authorization
 * check runs before the handler in enforce mode (or is recorded beside the old guard in shadow);
 * with public it carries the public marker.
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
  const wrapped = buildDoorHandler(marker, spec, handler);
  Object.defineProperty(wrapped, AUTHZ_DOOR, { value: marker });
  const handlers = [...(spec.middleware ?? []), wrapped];
  (router[method] as (path: string, ...handlers: express.RequestHandler[]) => unknown).call(router, path, ...handlers);
}

function buildDoorHandler(marker: DoorMarker, spec: DoorSpec, handler: express.RequestHandler): express.RequestHandler {
  const wrapped: express.RequestHandler = (req, res, next) => {
    if (spec.public) {
      void Promise.resolve(handler(req, res, next)).catch(next);
      return;
    }
    void (async () => {
      const carrier = req as DoorCarrier;
      const db = carrier.authzDb ?? getDb();
      const runtime = carrier.authzRuntime ?? systemRuntime;
      const now = carrier.authzNow ?? runtime.clock.now();
      const doorId = `route:${marker.method} ${marker.path}`;
      const workspaceId = workspaceFromRequest(carrier);
      const principal = spec.principal ? await spec.principal(req) : principalFromRequest(carrier);
      if (!principal) {
        res.status(401).json({ error: 'Authentication required', code: 'UNAUTHENTICATED' });
        return;
      }
      const mode = authzMode('routes');
      let decision: Decision | undefined;
      if (mode !== 'off') {
        const request: AuthzRequest = {
          action: spec.action!,
          principal,
          workspaceId,
          ...(spec.fields ? { fields: spec.fields(req) } : {}),
          ...(spec.facts ? { facts: spec.facts(req) } : {}),
        };
        try {
          if (spec.targetRecords) {
            const loaded = await loadRouteTargets(
              db, workspaceId, spec.targetRecords.table, spec.targetRecords.ids(req), spec.action!,
            );
            request.targets = loaded;
            request.target = loaded[0];
          } else if (spec.targetRecord) {
            request.target = await loadRouteTarget(
              db, workspaceId, spec.targetRecord.table, spec.targetRecord.id(req), spec.action!,
            );
          } else if (spec.target) {
            request.target = await spec.target(req);
          }
          decision = await decide(request, {
            db, runtime, now, door: doorId,
          });
        } catch (error) {
          if (isAuthzRefusal(error)) {
            decision = error.decision;
            await recordAuthzDecision(db, request, error.decision, getDeclaredAction(spec.action!), now, doorId);
          } else if (mode === 'enforce') {
            throw error;
          }
          // In shadow and warn a failed decision or target load never changes how the route runs.
        }
        if (decision && !decision.allow && mode === 'enforce') {
          res.status(decision.status).json({ error: decision.reason, code: decision.code });
          return;
        }
        if (decision) res.locals.authzDecision = decision;
      }
      const declaration: ActionDeclaration | undefined = getDeclaredAction(spec.action!);
      try {
        await withRouteEffects(declaration, {
          action: spec.action!,
          door: doorId,
          workspaceId,
          principalId: principal.id,
          db,
          now,
        }, () => handler(req, res, next));
      } catch (error) {
        if (isAuthzRefusal(error) && !res.headersSent) {
          res.status((error as AuthzRefusal).status).json({ error: error.message, code: error.code });
          return;
        }
        throw error;
      }
    })().catch(next);
  };
  return wrapped;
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
        if (!layer.route.stack.some(entry => isMarked(entry.handle))) {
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
        if (layer.route.stack.some(entry => isMarked(entry.handle))) continue;
        for (const entry of layer.route.stack) {
          if (typeof entry.handle === 'function') entry.handle = refuse;
        }
      } else if (layer.handle?.stack) {
        walk(layer.handle.stack);
      }
    }
  };
  walk(routerStackOf(app));
}

