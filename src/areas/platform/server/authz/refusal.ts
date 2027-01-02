import type express from 'express';
import { getDb } from '../../../../server/db/firestore';
import type { Runtime } from '../../domain/authz/runtimePorts';
import type { ActionId, AllowDecision, AuthzRequest, Principal, TargetRef } from '../../domain/authz/types';
import { systemRuntime } from '../systemRuntime';
import { decide, type DecideContext } from './decide';
import { AuthzRefusal } from './errors';

/** Extra values an authentication adapter or a test may attach to a request. */
export interface AuthzCarrier extends express.Request {
  authzPrincipal?: Principal;
  authzWorkspaceId?: string | null;
  authzDb?: DecideContext['db'];
  authzRuntime?: Runtime;
  authzNow?: number;
}

/** Decide one action and throw AuthzRefusal on refusal. The only helper doors call for a refusal. */
export async function requireAction(req: AuthzRequest, ctx: DecideContext): Promise<AllowDecision> {
  const decision = await decide(req, ctx);
  if (!decision.allow) throw new AuthzRefusal(decision);
  return decision;
}

function requestPrincipal(req: AuthzCarrier): Principal {
  if (req.authzPrincipal) return req.authzPrincipal;
  return {
    kind: 'anonymous', id: 'anonymous', credentialId: 'anonymous', credentialIssuedAt: 0,
    assurance: { aal: 'none' },
  };
}

function workspaceFromRequest(req: AuthzCarrier): string | null {
  if (req.authzWorkspaceId !== undefined) return req.authzWorkspaceId;
  const params = (req.params ?? {}) as Record<string, unknown>;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const value = params.workspaceId ?? body.workspaceId;
  return typeof value === 'string' && value ? value : null;
}

export interface AuthzMiddlewareOptions {
  target?: (req: express.Request) => Promise<TargetRef | undefined> | TargetRef | undefined;
  fields?: (req: express.Request) => string[] | undefined;
  facts?: (req: express.Request) => Record<string, unknown> | undefined;
}

/** Express middleware built on decide(). It runs before the action and answers a refusal itself. */
export function authzMiddleware(action: ActionId, opts: AuthzMiddlewareOptions = {}): express.RequestHandler {
  return (req, res, next) => {
    void (async () => {
      const carrier = req as AuthzCarrier;
      const request: AuthzRequest = {
        action,
        principal: requestPrincipal(carrier),
        workspaceId: workspaceFromRequest(carrier),
        ...(opts.target ? { target: await opts.target(req) } : {}),
        ...(opts.fields ? { fields: opts.fields(req) } : {}),
        ...(opts.facts ? { facts: opts.facts(req) } : {}),
      };
      const decision = await decide(request, {
        db: carrier.authzDb ?? getDb(),
        runtime: carrier.authzRuntime ?? systemRuntime,
        ...(carrier.authzNow !== undefined ? { now: carrier.authzNow } : {}),
        door: `middleware:${action}`,
      });
      if (!decision.allow) {
        res.status(decision.status).json({ error: decision.reason, code: decision.code });
        return;
      }
      res.locals.authzDecision = decision;
      next();
    })().catch(next);
  };
}

export { AuthzRefusal };
