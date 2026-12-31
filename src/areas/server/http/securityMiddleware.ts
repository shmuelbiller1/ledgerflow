import express from "express";
import cors from "cors";
import compression from "compression";
import helmet from "helmet";
import { supabaseUrl } from "../auth/supabaseAuth";
import { isAiStudioProxy } from "./origins";
import { requestContext } from "./requestContext";
import { localizeApiResponses } from "./localizeApiResponses";
import { logSafeDetail } from "../utils/logSafe";
import { guardConsole } from "../utils/logger";
import { getStartupProblems } from "../config/assertStartupConfig";

export const PERMISSIONS_POLICY = 'camera=(), microphone=(self), geolocation=(), usb=(), payment=(self)';
import {
  APP_INLINE_SCRIPT_HASHES, CSP_REPORT_PATH, configuredSupabaseConnectSources, connectSources,
  cspRollout, helmetDirectives, tightenedCspDirectives, tightenedCspHeaderValue,
} from "./contentSecurityPolicy";

/** CORS, proxy trust, compression, security headers and request logging (F-01, moved from server.ts). */
export function applySecurityMiddleware(app: express.Express, isAllowedOrigin: (origin: string) => boolean): void {
  const aiStudioProxy = isAiStudioProxy();
  const rollout = cspRollout();
  const tightened = {
    supabaseSources: configuredSupabaseConnectSources(process.env, supabaseUrl()),
    inlineScriptHashes: APP_INLINE_SCRIPT_HASHES,
    frameAncestors: aiStudioProxy ? ["*"] : ["'self'"],
  };
  app.use(cors({
    origin: (origin, callback) => {
      if (!origin || isAllowedOrigin(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true
  }));

  // Efficiency & Security Middleware
  app.set("trust proxy", 1); 
  app.use(compression());
  app.use(helmet({
    contentSecurityPolicy: process.env.NODE_ENV === 'production' ? {
      // S-23 stage three: once the report-only summary is empty, CSP_TIGHTEN=enforce makes the
      // tightened policy the one the browser obeys (no 'unsafe-inline' script, form-action 'self').
      // It keeps reporting, so a directive that turns out to block something still says so.
      directives: rollout === 'enforce'
        ? helmetDirectives(tightenedCspDirectives({ ...tightened, reportUri: CSP_REPORT_PATH })) : {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", "https://cdn.plaid.com"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        imgSrc: ["'self'", "data:", "blob:", "https:"],
        // The configured Supabase project(s): data/auth (https) and live updates (wss) — AUD-12
        connectSrc: connectSources(configuredSupabaseConnectSources(process.env, supabaseUrl())),
        fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"],
        frameSrc: ["'self'", "https://*.stripe.com", "https://cdn.plaid.com"],
        frameAncestors: aiStudioProxy ? ["*"] : ["'self'"]
      }
    } : false,
    crossOriginEmbedderPolicy: false,
    frameguard: aiStudioProxy ? false : { action: 'sameorigin' },
    hsts: process.env.NODE_ENV === 'production' ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  }));

  // S-23 stage two: the tightened policy alongside the enforced one, so the browser reports what it
  // would have blocked (cspReportRoutes.ts) without a single page breaking while it is still allowed.
  if (rollout === 'report-only') {
    const reportOnly = tightenedCspHeaderValue({ ...tightened, reportUri: CSP_REPORT_PATH });
    app.use((_req, res, next) => {
      res.setHeader('Content-Security-Policy-Report-Only', reportOnly);
      next();
    });
  }
  // S-25 / #827: browser features the app never uses are switched off for every page and frame
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
    next();
  });
  // LF-04 / DEF-033 / DEF-078: every API answer is private and never stored — books, PDFs, zips and
  // errors alike — so neither a shared cache nor the browser's disk keeps a copy (a shared computer).
  // Set first, so a route that has a reason to differ (a public status ping) can still say so itself.
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  // #1456: before any route can log
  guardConsole();
  // D-21: request id + one JSON access line per /api request (replaces the morgan text line).
  app.use(requestContext());
  app.use(withoutServerFaultDetails);
  // F-29: a server missing a required setting answers every API call with one clear refusal naming the settings,
  // instead of crashing or failing in a different way on each screen. The health check still answers.
  app.use(notConfiguredGuard());
}

/** LB-30: a 5xx answer's `details` text is the thrown message: it goes to the log, never to the caller. */
export const withoutServerFaultDetails: express.RequestHandler = (req, res, next) => {
  // Opt-in Spanish refusal/answer text via ?locale=es or ?lang=es.
  localizeApiResponses(req, res, () => {
    const json = res.json.bind(res);
    res.json = (body: unknown) => {
      if (res.statusCode < 500 || !body || typeof body !== 'object' || typeof (body as { details?: unknown }).details !== 'string') return json(body);
      const { details, ...rest } = body as Record<string, unknown>;
      console.error('[API fault] %s', logSafeDetail(details));
      return json(rest);
    };
    next();
  });
};

/** F-29: 503 SERVER_NOT_CONFIGURED for every /api call while startup found required settings missing. */
export function notConfiguredGuard(problems: () => readonly string[] = getStartupProblems): express.RequestHandler {
  return (req, res, next) => {
    const missing = problems();
    if (!missing.length || !req.path.startsWith('/api') || req.path === '/api/health') return next();
    res.status(503).json({
      code: 'SERVER_NOT_CONFIGURED',
      message: `The server is missing required settings: ${missing.join(', ')}. The site owner must add them in the hosting settings (Vercel → Settings → Environment Variables) and redeploy.`,
      missing,
    });
  };
}

/** Explicit bulk import and backup-restore routes allowed up to 50 MB JSON; file-ingestion AI routes cap at 15 MB; all other routes cap at 1 MB (M-8). */
export const LARGE_JSON_ROUTE_PATTERNS: readonly RegExp[] = [
  /^\/api\/v1\/workspaces\/[^/]+\/restore\/?$/,
  /^\/api\/v1\/commands\/account\.importarchive\/?$/,
  /^\/api\/v1\/workspaces\/[^/]+\/import-records\/?$/,
  /^\/api\/v1\/workspaces\/[^/]+\/pay-runs\/imports(?:\/|$)/,
  /^\/api\/v1\/commands\/payroll\.import(?:\/preview)?\/?$/,
  /^\/api\/v1\/open-items(?:\/|$)/,
  /^\/api\/v1\/transactions\/(?:bulk|batch|batch-create)\/?$/,
];

export const INGEST_JSON_ROUTE_PATTERNS: readonly RegExp[] = [
  /^\/api\/(?:v1\/)?ai\/(?:process|receipt|parse|vision|ocr)(?:\/|$)/,
  /^\/api\/(?:v1\/)?workspaces\/[^/]+\/documents(?:\/|$)/,
];

/**
 * G-17: the public vendor upload parses its own body (up to 4.4 MB: Vercel refuses anything over 4.5 MB) only
 * after the token shape and the per-IP limit are checked, so the global parser skips that path.
 */
export const VENDOR_UPLOAD_JSON_ROUTE = /^\/api\/v1\/public\/vendor-upload\/[^/]+\/?$/;

export function isVendorUploadRoute(method: string, pathOnly: string): boolean {
  return method === "POST" && VENDOR_UPLOAD_JSON_ROUTE.test(pathOnly);
}

/** Connected-app raw bytes parse their own body (up to 4.4 MB) like the vendor upload route. */
export const AGENT_FILE_UPLOAD_ROUTE = /^\/api\/v1\/agent\/v1\/files\/uploads\/[^/]+\/content\/?$/;

export function isAgentFileUploadRoute(method: string, pathOnly: string): boolean {
  return method === "POST" && AGENT_FILE_UPLOAD_ROUTE.test(pathOnly);
}

export function isLargeJsonRoute(method: string, pathOnly: string): boolean {
  if (method !== "POST" && method !== "PUT") return false;
  return LARGE_JSON_ROUTE_PATTERNS.some((pattern) => pattern.test(pathOnly));
}

export function isIngestJsonRoute(method: string, pathOnly: string): boolean {
  if (method !== "POST" && method !== "PUT") return false;
  return INGEST_JSON_ROUTE_PATTERNS.some((pattern) => pattern.test(pathOnly));
}

export function containsNullByte(root: unknown): boolean {
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === "string") {
      if (current.includes("\0")) return true;
    } else if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i += 1) stack.push(current[i]);
    } else if (current !== null && typeof current === "object") {
      for (const [k, v] of Object.entries(current)) {
        if (k.includes("\0")) return true;
        stack.push(v);
      }
    }
  }
  return false;
}

export function applyJsonBodyParser(app: express.Express): void {
  const defaultJson = express.json({ limit: "1mb" });
  const ingestJson = express.json({ limit: "15mb" });
  const bulkJson = express.json({ limit: "50mb" });
  app.use((req, res, next) => {
    const pathOnly = (req.originalUrl || req.url || "").split("?")[0];
    if (isVendorUploadRoute(req.method, pathOnly) || isAgentFileUploadRoute(req.method, pathOnly)) return next();
    const parser = isLargeJsonRoute(req.method, pathOnly)
      ? bulkJson
      : isIngestJsonRoute(req.method, pathOnly)
        ? ingestJson
        : defaultJson;
    parser(req, res, (err) => {
      if (err) {
        const status = typeof (err as { status?: unknown }).status === "number"
          ? (err as { status: number }).status
          : typeof (err as { statusCode?: unknown }).statusCode === "number"
            ? (err as { statusCode: number }).statusCode
            : 400;
        const message = status === 413
          ? "Request body exceeds the maximum allowed payload size."
          : "Malformed JSON request body.";
        return res.status(status).json({ status: "error", error: message, message });
      }
      req.body ??= {};
      if (containsNullByte(req.body)) {
        const message = "Request body must not contain NUL bytes.";
        return res.status(400).json({ status: "error", error: message, message });
      }
      next();
    });
  });
}
