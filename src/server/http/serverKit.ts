/**
 * Shared server helpers (moved out of server.ts, F-01): sign-in checks, workspace access, error
 * replies, the audit writer, the admin billing config and report data loading. Route files import
 * them from here.
 */
import { BRAND } from '../../config/brand';
import express from "express";
import path from "path";
import os from "os";
import multer from "multer";
import type { ChartAccount, Transaction as LedgerTransaction } from "../../types";
import { errorMessage, requestUser } from "../auth/requestUser";
import { LEDGER_WRITER_ROLES, roleInWorkspace } from "../middleware/requireLedgerWriter";
import { assertDeveloperUsageQuota } from "../services/developerUsageQuota";
import { writeServerAuditLog } from "../services/auditLogService";
import { SecurityService } from "../../services/securityService";
import { assertWorkspaceAccess, getDb } from "../db/firestore";
import type { DocumentData, Transaction } from "../db/firestore";
import { verifyIdToken } from "../auth/supabaseAuth";
import { hasPlatformAdminOverride, isDirectoryPlatformAdmin, refreshDirectoryAdminAuthority } from "../../areas/platform/server/platformAdminDirectory";
import type { DecodedIdToken } from "../auth/supabaseAuth";
import { ZodError } from "zod";
import { logApiError, logSafe, logSafeFields, logSafeMessage } from '../utils/logSafe';
import { safeRequestTarget } from './safeRequestTarget';

// one copy of the workspace-time-zone date lives in utils/formatTzDate.ts; re-exported for the route files
export { formatTzDate } from '../utils/formatTzDate';

// --- Types ---
export interface AuthUser extends DecodedIdToken {
  email_verified: boolean;
}

export interface AuthenticatedRequest extends express.Request {
  user: AuthUser;
}

// Temporary upload folder (the only writable place on Vercel); files are deleted after parsing.
export const UPLOAD_DIR = path.join(os.tmpdir(), "ledgerflow-uploads");
export const upload = multer({
  dest: UPLOAD_DIR,
  limits: {
    fileSize: 8_000_000, // 8 MB limit; keep uploads at Sonar's recommended maximum
    files: 1
  }
});

// --- Global Admin Pricing & Billing Overrides System ---
export const globalAdminConfig = {
  creditCostMultiplier: 1.0,
  quotaCentsMultiplier: 1.0,
  bypassBilling: false,
  customKeyCreditCharge: 10,
  customKeyCentsCharge: 0,
  maxRegistrationLimit: 100,
  freeWorkspaceTxCap: 100,
};

export async function syncGlobalAdminConfig() {
  globalConfigLoadedAt = Date.now();
  try {
    const db = getDb();
    const doc = await db.collection("admins").doc("globalConfig").get();
    if (doc.exists) {
      const data = doc.data() || {};
      Object.assign(globalAdminConfig, {
        creditCostMultiplier: data.creditCostMultiplier !== undefined ? Number(data.creditCostMultiplier) : 1.0,
        quotaCentsMultiplier: data.quotaCentsMultiplier !== undefined ? Number(data.quotaCentsMultiplier) : 1.0,
        bypassBilling: data.bypassBilling === true,
        customKeyCreditCharge: data.customKeyCreditCharge !== undefined ? Number(data.customKeyCreditCharge) : 10,
        customKeyCentsCharge: data.customKeyCentsCharge !== undefined ? Number(data.customKeyCentsCharge) : 0,
        maxRegistrationLimit: data.maxRegistrationLimit !== undefined ? Number(data.maxRegistrationLimit) : 100,
        freeWorkspaceTxCap: data.freeWorkspaceTxCap !== undefined ? Number(data.freeWorkspaceTxCap) : 100,
      });
      if (process.env.NODE_ENV !== 'test') console.debug("🌀 [Global Billing Config Sync] Loaded from database:", globalAdminConfig);
    }
  } catch {
    // not in tests: a stray line on stdout can land inside node:test's own message stream from a test file and
    // fail it ("Unable to deserialize cloned data", seen on the docs tests, 4 Dec)
    if (process.env.NODE_ENV !== 'test') console.debug("🌀 [Global Billing Config Sync] Bypassed (Using default settings)");
  }
}

/**
 * AUP-05: the config above is read from memory by billing and registration checks, and was loaded once when the
 * app was built. An instance that stays warm (Vercel keeps functions for a long time, and several run at once)
 * kept charging the old multipliers or the old bypass flag after an admin changed them. So an instance re-reads
 * it from the database when its copy is older than this, at most one read per instance per window. A failed
 * read keeps the last good values (syncGlobalAdminConfig does not reset them) and waits a window to try again.
 */
export const GLOBAL_CONFIG_TTL_MS = 30_000;
let globalConfigLoadedAt = 0;
let globalConfigLoading: Promise<void> | null = null;
export function refreshGlobalAdminConfigIfStale(now: number = Date.now()): Promise<void> {
  if (now - globalConfigLoadedAt < GLOBAL_CONFIG_TTL_MS) return Promise.resolve();
  // concurrent requests share one read
  globalConfigLoading ??= syncGlobalAdminConfig().finally(() => { globalConfigLoading = null; });
  return globalConfigLoading;
}
/** Forget how old this instance's copy is, so the next API request re-reads it (tests; a deploy hook could use it too). */
export function invalidateGlobalAdminConfig(): void { globalConfigLoadedAt = 0; }
/** Workspace overrides of the admin billing settings (all optional). */
export interface WorkspaceBillingOverrides {
  creditCostMultiplier?: number | string;
  quotaCentsMultiplier?: number | string;
  customKeyCreditCharge?: number | string;
  customKeyCentsCharge?: number | string;
  bypassBilling?: boolean;
}

export function calculateWorkspaceCharges(wsData: WorkspaceBillingOverrides | null | undefined, baseCredits: number, baseCents: number, isCustomKeyUsed: boolean) {
  const creditMult = wsData?.creditCostMultiplier !== undefined 
    ? Number(wsData.creditCostMultiplier) 
    : globalAdminConfig.creditCostMultiplier;
    
  const centsMult = wsData?.quotaCentsMultiplier !== undefined 
    ? Number(wsData.quotaCentsMultiplier) 
    : globalAdminConfig.quotaCentsMultiplier;

  let credits = baseCredits;
  let cents = baseCents;

  if (isCustomKeyUsed) {
    const wsCustomCredit = wsData?.customKeyCreditCharge !== undefined ? Number(wsData.customKeyCreditCharge) : null;
    credits = wsCustomCredit !== null ? wsCustomCredit : globalAdminConfig.customKeyCreditCharge;

    const wsCustomCents = wsData?.customKeyCentsCharge !== undefined ? Number(wsData.customKeyCentsCharge) : null;
    cents = wsCustomCents !== null ? wsCustomCents : globalAdminConfig.customKeyCentsCharge;
  }

  credits = Math.round(credits * creditMult);
  cents = Number((cents * centsMult).toFixed(6)); // Preserve micro-penny accuracy for accurate usage representation

  const bypass = wsData?.bypassBilling === true || globalAdminConfig.bypassBilling === true;
  if (bypass) {
    credits = 0;
    cents = 0;
  }

  return { credits, cents };
}

/**
 * Standard API error response
 */
/** #914: a guard's refusal ("FORBIDDEN…", "PAYMENT_REQUIRED…") is a 403/402, never a server fault. */
const FORBIDDEN_MESSAGE = /^(?:FORBIDDEN|PERMISSION_DENIED)\b|^Unauthorized: (?:You are not a member of this workspace|API key is scoped strictly to workspace)/;
export function isForbidden(message: string | undefined): boolean {
  return typeof message === 'string' && FORBIDDEN_MESSAGE.test(message);
}

export function refusalStatus(message: string | undefined): 402 | 403 | undefined {
  if (isForbidden(message)) return 403;
  if (typeof message === 'string' && /^PAYMENT_REQUIRED\b/.test(message)) return 402;
  return undefined;
}

/**
 * The refusal codes a command raises when the caller may not do the thing: not signed in, not in these
 * books, the wrong role, a key scoped to another workspace, a person's own action behind an API key, a
 * step-up that is missing.
 */
const REFUSAL_CODES: ReadonlySet<string> = new Set([
  'UNAUTHENTICATED', 'NOT_A_MEMBER', 'WORKSPACE_SCOPE', 'ROLE_REQUIRED',
  'FORBIDDEN', 'PERMISSION_DENIED', 'PERSON_ONLY', 'TWO_STEP_REQUIRED', 'RECENT_SIGN_IN_REQUIRED',
]);

/**
 * The HTTP status a command's refusal answers with, from its error code, never from words in its message.
 * Payment routes used to match "not a member" / "Forbidden" text in four places: a message that happened
 * to contain those words (a contact's name, a note) would refuse as 403, and a refusal that said it in
 * other words would answer 400. The code is the fact; the message is for people.
 */
export function commandRefusalStatus(outcome: { code?: string } | null | undefined): number | undefined {
  const code = typeof outcome?.code === 'string' ? outcome.code : '';
  if (code === 'PERIOD_LOCKED') return 409;
  return REFUSAL_CODES.has(code) ? 403 : undefined;
}

/**
 * The code for a refusal a service raises as an exception in its own words. A few payment services still say
 * "Forbidden: …" or "Unauthorized: …" instead of carrying a code; this reads that one prefix once, for the
 * routes that have no code to read. New code carries a code (`CommandRefusal`, or `status` on the error).
 */
export function serviceRefusalCode(error: unknown): 'FORBIDDEN' | 'PERIOD_LOCKED' | undefined {
  const message = errorMessage(error);
  if (/^(?:forbidden|permission_denied|unauthorized)\b/i.test(message)) return 'FORBIDDEN';
  if (/^Period Locked\b/i.test(message)) return 'PERIOD_LOCKED';
  return undefined;
}

export function responseRequestId(res: { getHeader?: (name: string) => unknown } | null | undefined): string | undefined {
  const raw = typeof res?.getHeader === 'function' ? res.getHeader('x-request-id') : undefined;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function sendError(res: express.Response, message: string, status: number = 500, details?: unknown) {
  const requestId = responseRequestId(res);
  // routes often pass a generic headline and the thrown message as `details`: classify either
  const refused = status >= 500 ? refusalStatus(message) ?? refusalStatus(typeof details === 'string' ? details : undefined) : undefined;
  if (refused) {
    // the guard's own wording stays in the log; the caller gets the status and a plain reason
    console.warn("[API Refusal] %s: %s (Path: %s)", refused, logSafeMessage(message), logSafe(safeRequestTarget(res.req?.originalUrl || "unknown")), logSafeFields(details));
    res.status(refused).json({
      status: "error",
      message: refused === 403 ? "Forbidden" : "Payment required: the workspace's compute credits are used up.",
      ...(requestId ? { requestId } : {}),
    });
    return;
  }
  logApiError(status, message, res.req?.originalUrl, details);
  // a server fault's own wording (a thrown message, passed as `details`) stays in the log above
  res.status(status).json({
    status: "error",
    message,
    ...(details && !(status >= 500 && typeof details === 'string') ? { details } : {}),
    ...(requestId ? { requestId } : {}),
  });
}

/**
 * Centralized API error handler
 */
export function handleApiError(res: express.Response, err: unknown) {
  const message = errorMessage(err) || String(err) || "";
  const code = (err as { code?: unknown } | null)?.code ?? "";

  console.error("[Handling API Error]", err);
  console.error("[API Error Details] message:", message, "code:", code);

  // a body that fails its schema is the caller's mistake (C5: exact, never a 500)
  if (err instanceof ZodError) {
    return sendError(res, err.issues[0]?.message || "Invalid request", 400);
  }
  // services raise precise status errors (400/404/409…); keep them exact instead of a 500 (C5)
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === "number" && status >= 400 && status < 600) {
    return sendError(res, message, status);
  }

  if (message.includes("UNAUTHENTICATED") || code === 16) {
    return sendError(res, "Unauthenticated: " + message, 401);
  }
  // "not a member" is a refusal, not a server fault (AUD-09 step 3: a non-member revoking an API key got 500)
  if (message.includes("FORBIDDEN") || message.includes("PERMISSION_DENIED") || /not a member/i.test(message) || code === 7) {
    return sendError(res, "Forbidden access: " + message, 403);
  }
  if (message.includes("NOT_FOUND") || code === 5) {
    return sendError(res, "Resource not found: " + message, 404);
  }
  if (message.includes("INVALID_ARGUMENT") || message.includes("FAILED_PRECONDITION") || code === 3 || code === 9) {
    return sendError(res, "Unprocessable Entity: " + message, 422);
  }
  if (message.includes("ALREADY_EXISTS") || code === 6) {
    return sendError(res, "Conflict: " + message, 409);
  }
  // AUP-27: a spending or credit limit is the caller's to fix (429 / 402, as the named commands answer), not a 500
  if (code === 'QUOTA_EXCEEDED' || message.startsWith('QUOTA_EXCEEDED')) return sendError(res, message, 429);
  if (code === 'PAYMENT_REQUIRED' || message.startsWith('PAYMENT_REQUIRED')) return sendError(res, message, 402);

  sendError(res, message || "Internal Server Error", 500);
}

/**
 * Authorization & Context Helper
 */
export async function authorizeWorkspace(req: AuthenticatedRequest, workspaceId: string) {
  const db = getDb();
  
  if (!workspaceId || typeof workspaceId !== 'string') {
    throw new Error("NOT_FOUND: Invalid workspace identifier provided.");
  }

  try {
    const { data, user: currentUser } = await assertWorkspaceAccess(db, workspaceId, req.user);
    // Continue with the identity that actually passed the directory and membership checks.
    req.user = currentUser;
    
    // Administrative Policy Enforcement & Access Matrix Checks
  const url = req.originalUrl || req.url || "";
    const isBillingOrMetadataRoute = url.includes("/billing/status") || url.includes("/billing/record-compute");
    const isSystemAdmin = hasPlatformAdminOverride(currentUser);

    if (!isSystemAdmin && !isBillingOrMetadataRoute) {
      // 1. Account Freeze enforcement (concurrentUserLimit = 0 denotes administratively frozen account)
      if (data?.concurrentUserLimit === 0) {
        throw new Error(`FORBIDDEN: This workspace is administratively suspended/frozen by Systems Administration. Please contact ${BRAND.supportEmail}.`);
      }

      const method = req.method || "GET";
      const isMutation = ["POST", "PUT", "DELETE", "PATCH"].includes(method);
      if (isMutation && !LEDGER_WRITER_ROLES.includes(roleInWorkspace(data, currentUser.uid))) {
        throw new Error("FORBIDDEN: your role in this workspace is read-only.");
      }
      const isCreditSensitive = isMutation || url.includes("/brain/");

      if (isCreditSensitive) await assertDeveloperUsageQuota(db, workspaceId, data);
    }
    
    return data;
  } catch (err) {
    if (errorMessage(err) && (errorMessage(err).includes("FORBIDDEN") || errorMessage(err).includes("PAYMENT_REQUIRED") || errorMessage(err).includes("QUOTA_EXCEEDED"))) {
      throw err;
    }
    throw err;
  }
}

/**
 * The AI and diagnostics reads all start the same way: the workspace in `?workspaceId` (or the one
 * the API key belongs to), authorized, with its chart of accounts and its entries. One helper keeps
 * those reads from loading the ledger three different ways.
 */
export type QueriedWorkspaceLedger =
  | { error: string }
  | { workspaceId: string; db: ReturnType<typeof getDb>; accounts: ChartAccount[]; transactions: LedgerTransaction[] };

export async function loadQueriedWorkspaceLedger(
  req: express.Request,
  missingWorkspaceMessage = 'Missing workspaceId query parameter',
): Promise<QueriedWorkspaceLedger> {
  const workspaceId = (req.query.workspaceId as string) || requestUser(req).developerWorkspaceId;
  if (!workspaceId) return { error: missingWorkspaceMessage };

  await authorizeWorkspace(req as AuthenticatedRequest, workspaceId);

  const db = getDb();
  const [accountsSnap, transactionsSnap] = await Promise.all([
    db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get(),
    db.collection('transactions').where('workspaceId', '==', workspaceId).get(),
  ]);
  return {
    workspaceId,
    db,
    accounts: accountsSnap.docs.map(d => ({ id: d.id, ...d.data() }) as ChartAccount),
    transactions: transactionsSnap.docs.map(d => ({ id: d.id, ...d.data() }) as LedgerTransaction),
  };
}

/**
 * Authentication Middleware
 */
export const authenticate = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    // Return 401 silently for logs to avoid cluttering with pre-auth probes
    return res.status(401).json({ status: "error", message: "Unauthorized: No token provided" });
  }

  const idToken = authHeader.split("Bearer ")[1];

  await refreshGlobalAdminConfigIfStale(); // AUP-05: billing reads this instance's copy of the admin config

  try {
    const decodedToken = await verifyIdToken(idToken) as AuthUser;
    const effectiveUser = await refreshDirectoryAdminAuthority(getDb(), decodedToken as AuthUser);

    const isAnonymous = effectiveUser.firebase?.sign_in_provider === 'anonymous';
    if (!effectiveUser.email_verified && !isAnonymous && !hasPlatformAdminOverride(effectiveUser)) {
      return sendError(res, "Access Denied: Please verify your email address.", 403);
    }

    (req as AuthenticatedRequest).user = effectiveUser;
    next();
  } catch (error) {
    sendError(res, "Unauthorized: Invalid token", 401, error);
  }
};

/**
 * Optional Authentication Middleware for Telemetry
 * If valid Bearer token exists, attaches user; otherwise gracefully proceeds as unauthenticated
 */
export const optionalAuthenticate = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return next();
  }

  const idToken = authHeader.split("Bearer ")[1];
  try {
    const decodedToken = await verifyIdToken(idToken) as AuthUser;
    (req as AuthenticatedRequest).user = await refreshDirectoryAdminAuthority(getDb(), decodedToken as AuthUser);
  } catch {
    // Non-blocking: unauthenticated telemetry fallback
  }
  next();
};

/**
 * Admin routes guard. The sign-in claim is only the fast path: #1335 C2 requires that a revoked
 * administrator's still-valid token stops working at once, so the directory (`admins` index or
 * `users.role`) has the final word. Fail closed — an admin route that cannot verify admin rights
 * does not run. `grant-admin` and both write paths keep the directory in step with the claim.
 */
export const requireAdmin = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const user = (req as AuthenticatedRequest).user;
  if (!user?.uid || user.usedApiKeyId || user.developerWorkspaceId) {
    return res.status(403).json({ status: "error", message: "Forbidden: Admin privileges required." });
  }
  // A successful directory read is authoritative in both directions. In particular, a revoked
  // admin remains a 403 even if the process later loses its database configuration.
  if (user.platformAdminDirectoryChecked === true && !hasPlatformAdminOverride(user)) {
    return res.status(403).json({
      status: "error",
      message: "Your platform admin rights were removed. Sign in again to refresh this session.",
    });
  }
  // The same sources the pool accepts — with none of them set there is no directory to consult, so
  // refuse: an admin route that cannot verify admin rights must not run. Preserve the old 403 for a
  // known non-admin, while a claim that merely asks for admin receives the unavailable 503. The
  // claim is only used to choose the error here, never to grant access.
  const configuredDbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.SUPABASE_DB_URL || '';
  if (!configuredDbUrl.startsWith('postgres')) {
    const appMetadata = user.app_metadata as Record<string, unknown> | undefined;
    const adminClaimHint = user.admin === true || user.role === 'admin'
      || appMetadata?.admin === true || appMetadata?.role === 'admin';
    if (adminClaimHint) {
      return res.status(503).json({
        status: "error",
        message: "Admin verification is unavailable right now; try again.",
      });
    }
    return res.status(403).json({ status: "error", message: "Forbidden: Admin privileges required." });
  }
  try {
    const db = getDb();
    // The directory is the final word in both directions. Do not use a stale JWT claim as a
    // fast-path rejection (which would hide a newly granted admin), or as a fast-path acceptance.
    const directoryAdmin = await isDirectoryPlatformAdmin(db, user.uid);
    (req as AuthenticatedRequest).user = {
      ...user,
      admin: directoryAdmin || undefined,
      role: directoryAdmin ? 'admin' : user.role === 'admin' ? undefined : user.role,
      platformAdminDirectoryChecked: true,
    };
    if (directoryAdmin) return next();
    return res.status(403).json({
      status: "error",
      message: "Your platform admin rights were removed. Sign in again to refresh this session.",
    });
  } catch (err) {
    console.error("[requireAdmin] directory verification failed:", err);
    return res.status(503).json({
      status: "error",
      message: "Admin verification is unavailable right now; try again.",
    });
  }
};

export async function writeAuditLog(
  userId: string, 
  email: string, 
  action: string, 
  details: string, 
  workspaceId: string = 'system',
  before?: unknown,
  after?: unknown,
  transaction?: Transaction
) {
  try {
    const db = getDb();
    await writeServerAuditLog({
      workspaceId,
      uid: userId,
      email,
      action,
      entityType: 'system',
      entityId: workspaceId,
      details: {
        description: details,
        before: before || null,
        after: after || null
      }
    }, { db, tx: transaction });
  } catch (err) {
    console.warn("[AuditLog] Failed to persist audit log entry to database:", errorMessage(err));
  }
}

/**
 * Same row as `writeAuditLog`, but a failure throws: for privilege changes, where an unlogged change must roll back (#826).
 */
export async function writeAuditLogStrict(
  userId: string, email: string, action: string, details: string, workspaceId: string,
  before: unknown, after: unknown, transaction: Transaction,
) {
  await writeServerAuditLog({
    workspaceId, uid: userId, email, action, entityType: 'system', entityId: workspaceId,
    details: { description: details, before: before || null, after: after || null },
  }, { db: getDb(), tx: transaction });
}

/**
 * Shared data fetcher for reports to ensure consistent auth and efficiency
 */
export async function getReportContext(req: AuthenticatedRequest, workspaceId: string) {
  const db = getDb();
  await authorizeWorkspace(req, workspaceId);
  const accountsSnap = await db.collection("chartAccounts").where("workspaceId", "==", workspaceId).get();
  
  // Streaming approach for transactions guarantees linear memory bounds and prevents Node.js OOM crashes on 100,000+ entries
  const transactions: LedgerTransaction[] = [];
  const txStream = db.collection("transactions").where("workspaceId", "==", workspaceId).stream();
  
  // the row's own id: a restored entry's data does not repeat it (DA-07)
  for await (const chunk of txStream as AsyncIterable<{ id: string; data: () => DocumentData }>) {
    transactions.push({ ...chunk.data(), id: chunk.id } as LedgerTransaction);
  }
  
  return {
    accounts: accountsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }) as ChartAccount),
    transactions
  };
}

/**
 * Resolves the active Gemini API key for a user (supporting BYOK encrypted key or server fallback)
 */
export async function resolveUserGeminiApiKey(uid?: string): Promise<{ apiKey: string; isCustom: boolean }> {
  if (!uid) {
    return { apiKey: process.env.GEMINI_API_KEY || "", isCustom: false };
  }
  try {
    const db = getDb();
    const userDoc = await db.collection("users").doc(uid).get();
    if (userDoc.exists) {
      const data = userDoc.data();
      if (data?.geminiApiKeyEncrypted) {
        try {
          const decrypted = SecurityService.decryptSensitiveField(data.geminiApiKeyEncrypted);
          if (decrypted) return { apiKey: decrypted, isCustom: true };
        } catch (decryptErr) {
          console.warn("[resolveUserGeminiApiKey] Failed to decrypt user key:", decryptErr);
        }
      }
      if (data?.geminiApiKey) {
        return { apiKey: data.geminiApiKey, isCustom: true };
      }
    }
  } catch (err) {
    console.warn("[resolveUserGeminiApiKey] Error fetching user API key:", errorMessage(err));
  }
  return { apiKey: process.env.GEMINI_API_KEY || "", isCustom: false };
}

/** One request to the developer API, kept in memory for GET /api/v1/logs (the last 100). */
export interface ApiLog {
  id: string;
  timestamp: string;
  method: string;
  path: string;
  /** Exact workspace context when known; do not infer from masked keys at read time. */
  workspaceId?: string;
  statusCode: number;
  latencyMs: number;
  apiKeyUsed: string;
  ip: string;
}

/** What route files moved out of server.ts need from buildApp(): its rate limiters and the API log. */
export interface ServerContext {
  apiLogs: ApiLog[];
  apiLimiter: express.RequestHandler;
  matchLimiter: express.RequestHandler;
  limiter: express.RequestHandler;
}

/**
 * The stored path of a file multer just saved, checked to lie inside the upload folder (code-scanning
 * alerts 11–19: the path comes from the request object, so prove it is multer's own temp file).
 */
export function uploadedFilePath(file: { path: string }): string {
  const root = path.resolve(UPLOAD_DIR) + path.sep;
  const resolved = path.resolve(file.path);
  if (!resolved.startsWith(root)) throw new Error("Upload is outside the upload folder");
  return resolved;
}
