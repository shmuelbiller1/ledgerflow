import type express from "express";
import crypto from "crypto";
import { logContext, logger, type LogContext } from "../utils/logger";
import { requestWorkspaceId } from "./apiRequestLog";
import { withRequestOrigin } from "../utils/entryOriginContext";
import { requestUser } from "../auth/requestUser";

const INCOMING_ID = /^[A-Za-z0-9_.-]{8,128}$/;

/**
 * The route pattern (`/api/v1/workspaces/:workspaceId/...`) once Express has matched one. Before that, or for a
 * path no route matches, a fixed label: the raw path could carry an email or other personal text.
 */
function routeOf(req: express.Request): string {
  const pattern = req.route?.path;
  return typeof pattern === 'string' ? `${mountPattern(req)}${pattern}` : UNMATCHED_ROUTE;
}

const STATIC_SEGMENT = /^(?:[a-z]+(?:-[a-z]+)*|v\d+)$/;

/**
 * Express gives nested routers the resolved mount path (`/workspaces/ws_demo/customers/c123/portal-link`), not its
 * pattern. Turn it back into a pattern: a segment that is a known parameter value becomes `:name`, and any other
 * segment that is not a plain path word (letters and hyphens, or `v1`) becomes `:param`, so IDs and personal text
 * never reach the log.
 */
function mountPattern(req: express.Request): string {
  const base = req.baseUrl || '';
  if (!base) return '';
  const byValue = new Map(Object.entries(req.params || {}).map(([name, value]) => [String(value), name]));
  return base.split('/').map(segment => {
    if (!segment) return segment;
    const name = byValue.get(decodeSegment(segment));
    if (name) return `:${name}`;
    return STATIC_SEGMENT.test(segment) ? segment : ':param';
  }).join('/');
}

/** A path segment as Express compares it with `req.params` values; a malformed escape is left as written. */
function decodeSegment(segment: string): string {
  try { return decodeURIComponent(segment); } catch { return segment; }
}

const WORKSPACE_ID = /^[a-zA-Z0-9_-]{1,128}$/;

/** The workspace for a log line: from the key, path or query, else the `workspaceId` a write names in its body. */
function workspaceOf(req: express.Request): string | undefined {
  const fromRequest = requestWorkspaceId(req);
  if (fromRequest) return fromRequest;
  const fromBody = (req.body as { workspaceId?: unknown } | undefined)?.workspaceId;
  return typeof fromBody === 'string' && WORKSPACE_ID.test(fromBody) ? fromBody : undefined;
}

export const UNMATCHED_ROUTE = '(unmatched)';

/**
 * D-21 / BN-01: gives every request an id (a caller's own `x-request-id` when it is a plain token,
 * otherwise a new one), returns it in the `x-request-id` header, and runs the rest of the request
 * inside that log context so every `logger` line written meanwhile carries it (with the matched
 * route pattern and workspace, read when the line is written). Each /api request, finished or cut off,
 * ends with one JSON access line: method, route, workspace, status and time taken — no query
 * values, bodies or personal data.
 */
export function requestContext(): express.RequestHandler {
  return (req, res, next) => {
    const incoming = req.headers['x-request-id'];
    const requestId = typeof incoming === 'string' && INCOMING_ID.test(incoming) ? incoming : crypto.randomUUID();
    res.setHeader('x-request-id', requestId);
    // F-22: routes that write raw `res.status(500).json({ ... })` instead of `sendError` still give the
    // caller the same requestId in the JSON body, without mutating caller objects or touching 2xx/array bodies.
    const originalJson = res.json.bind(res);
    res.json = ((body?: unknown) => {
      if (res.statusCode >= 400 && body !== null && typeof body === 'object' && !Array.isArray(body) && !('requestId' in body)) {
        return originalJson({ ...(body as Record<string, unknown>), requestId });
      }
      return originalJson(body);
    }) as typeof res.json;
    // route and workspace are read when a line is written, so a handler's own log lines get the matched
    // route pattern and the signed-in workspace too, not only the access line at the end
    const context = { requestId, method: req.method } as LogContext;
    Object.defineProperty(context, 'route', { enumerable: true, get: () => routeOf(req) });
    Object.defineProperty(context, 'workspaceId', { enumerable: true, get: () => workspaceOf(req) });
    const start = process.hrtime.bigint();
    let logged = false;
    const accessLine = () => {
      if (logged) return;
      logged = true;
      if (!(req.originalUrl || req.url || '').startsWith('/api')) return;
      const ms = Math.round(Number(process.hrtime.bigint() - start) / 1e5) / 10;
      // a client that went away before the response was complete still gets its line (as morgan did)
      const fields = res.writableFinished ? { status: res.statusCode, ms } : { status: res.statusCode, ms, aborted: true };
      logger.info('request', fields, context);
    };
    res.on('finish', accessLine);
    res.on('close', accessLine);
    logContext.run(context, () => withRequestOrigin(() => requestUser(req), next));
  };
}
