import { BRAND } from "../../config/brand";
import express from "express";
import crypto from "crypto";
import { getDb, FieldValue } from "../db/firestore";
import { getShardedCounterValue } from "../services/shardedCounterService";
import { verifyIdToken, authUserBanned } from "./supabaseAuth";
import { globalAdminConfig, refreshGlobalAdminConfigIfStale } from "../http/serverKit";
import { apiKeyLimit, apiKeyRateLimiter } from "../middleware/rateLimiters";
import type { AuthenticatedRequest, AuthUser } from "../http/serverKit";
import { commandRegistry } from "../commands/defaultRegistry";
import type { CommandRegistry } from "../commands/registry";
import { workspaceBillingBypassed } from "../services/platformGrantService";
import { refreshDirectoryAdminAuthority } from "../../areas/platform/server/platformAdminDirectory";

import { BRAND_NAME } from '../../config/brand';

/**
 * #941 (S-11): routes that act on a person's own account — sign-in history, revoking their sessions,
 * deleting their account, recovery codes, two-step settings — are for that person signed in, never for a
 * workspace API key, whatever scopes the key carries. The `account.*` commands are the same doors.
 */
export function isPersonOnlyPath(path: string): boolean {
  const [rawPath = '', query = ''] = path.split('?');
  const clean = rawPath.toLowerCase().replace(/\/$/, '');
  if (/^\/api\/v1\/(auth|account)(\/|$)/.test(clean)) return true;
  if (/^\/api\/v1\/billing\/(checkout|portal|verify-session|status)(\/|$)/.test(clean)) return true;
  // These reads contain employee bank/pay data, private correspondence, invite secrets, or a
  // complete workspace backup. A workspace key's read:workspaces scope is not person authority.
  // CSV is deliberately different: it contains only transaction rows and remains key-readable.
  if (/^\/api(?:\/v1)?\/workspaces\/[^/]+\/export$/.test(clean)) {
    const format = new URLSearchParams(query).get('format')?.trim().toLowerCase();
    return format !== 'csv';
  }
  if (/\/payslips(?:\/|$)/.test(clean)) return true;
  if (/\/(?:email-inbox|inbox)(?:\/|$)/.test(clean)) return true;
  if (/^\/api\/v1\/workspaces\/[^/]+\/invites$/.test(clean)) return true;
  const match = /\/commands\/([^/]+)/.exec(clean);
  if (!match) return false;
  let name = match[1];
  try { name = decodeURIComponent(name); } catch { /* an invalid name is refused by the command router */ }
  return name.split('.')[0] === 'account';
}

export function requiredApiKeyScope(
  method: string,
  path: string,
  registry: Pick<CommandRegistry, 'get'> = commandRegistry,
): string {
  const cleanPath = path.toLowerCase().split('?')[0].replace(/\/$/, '');
  const isWrite = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(method.toUpperCase());

  if (cleanPath.includes('/brain/')) return 'brain:analyze';
  // The explanation is posted only because its account list can be too long for a link; it reads.
  if (cleanPath.endsWith('/reports/explain')) return 'read:transactions';

  if (/(^|\/)commands(?:\/|$)/.test(cleanPath)) {
    if (!isWrite) return 'read:transactions';
    const match = /\/commands\/([^/]+)/.exec(cleanPath);
    let name = match?.[1] || '';
    try { name = decodeURIComponent(name); } catch { /* an invalid name will be refused by the command router */ }
    // #823 & #1073 §1C: every registered command declares its own explicit `apiKeyScope` policy metadata.
    // Unknown/unregistered names (including `constructor.x` / `__proto__.x`) fail closed to `write:workspaces`,
    // which no workspace API key is issued with, instead of falling through to `write:transactions`.
    return registry.get(name)?.apiKeyScope || 'write:workspaces';
  }
  if (cleanPath.includes('/transactions')) return isWrite ? 'write:transactions' : 'read:transactions';
  if (cleanPath.includes('/projects')) return isWrite ? 'write:projects' : 'read:projects';
  if (cleanPath.includes('/ledger')) return isWrite ? 'write:ledger' : 'read:ledger';
  if (cleanPath.includes('/workspaces')) {
    // Workspace settings are changed by people in the app, not by API keys.
    return isWrite ? 'write:workspaces' : 'read:workspaces';
  }
  if (cleanPath.includes('/metrics')) return 'read:transactions';
  if (cleanPath.includes('/logs')) return 'read:workspaces';
  if (cleanPath.includes('/status')) return 'read:workspaces';
  return isWrite ? 'write:transactions' : 'read:transactions';
}

/**
 * L-85: someone who lost the authenticator signs in with the password and uses a recovery code, so
 * that one call must accept a password-only session. Both ways to make it are excused — the legacy
 * URL, and the command that replaced its body (`account.userecoverycode`); no other command is.
 */
export function acceptsPasswordOnlySession(method: string, originalUrl: string): boolean {
  if (method.toUpperCase() !== 'POST') return false;
  const cleanPath = originalUrl.split('?')[0].replace(/\/$/, '');
  return cleanPath === '/api/v1/account/recovery-codes/use' || cleanPath === '/api/v1/commands/account.userecoverycode';
}

// Deep API Key Authentication Middleware
export const apiAuthenticate = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const authHeader = req.headers.authorization || (req.headers['x-api-key'] as string);
  if (!authHeader) {
    return res.status(401).json({ status: "error", message: "Unauthorized: Missing api token or X-API-Key." });
  }

  const token = authHeader.startsWith("Bearer ") ? authHeader.split("Bearer ")[1] : authHeader;

  await refreshGlobalAdminConfigIfStale(); // AUP-05: the bypass flag and multipliers below come from this instance's copy

  if (token.startsWith("lf_")) {
    try {
      const parts = token.split(".");
      if (parts.length !== 2) {
        return res.status(401).json({ status: "error", message: "Malformed credentials schema. Format must be {KeyID}.{SecretKey}." });
      }
      const [keyId, secretKey] = parts;
      
      // Correctly extract the workspace ID from lf_id_{workspaceId}_{randomHex}
      if (!keyId.startsWith("lf_id_")) {
        return res.status(401).json({ status: "error", message: "Invalid key prefix structure." });
      }
      const stripped = keyId.substring("lf_id_".length);
      const lastUnderscore = stripped.lastIndexOf("_");
      if (lastUnderscore === -1) {
        return res.status(401).json({ status: "error", message: "Malformed credentials signature identifier." });
      }
      const workspaceIdPattern = stripped.substring(0, lastUnderscore);
      
      // Fetch API key doc via standard Admin SDK bypass to ignore Firebase Rules block securely on backend
      const db = getDb();
      const keySnapshot = await db.collection("apiKeys").doc(keyId).get();
      if (!keySnapshot.exists) {
         return res.status(401).json({ status: "error", message: "API key signature is invalid or revoked." });
      }

      const docData = keySnapshot.data();

      // Check if the workspace manually matches
      const storedWorkspaceId = docData?.workspaceId;
      if (storedWorkspaceId !== workspaceIdPattern) {
         return res.status(401).json({ status: "error", message: "API key workspace mismatch." });
      }

      const storedHash = docData?.keyHash;
      if (!storedHash) {
         return res.status(401).json({ status: "error", message: "API key corrupt." });
      }

      const computedHash = crypto.createHash('sha256').update(secretKey).digest('hex');

      const storedBuf = Buffer.from(storedHash, 'hex');
      const computedBuf = Buffer.from(computedHash, 'hex');
      if (storedBuf.length !== computedBuf.length || !crypto.timingSafeEqual(storedBuf, computedBuf)) {
         return res.status(401).json({ status: "error", message: "API key signature is invalid." });
      }

      // Granular Expiration Check
      const expiresAt = docData?.expiresAt;
      if (expiresAt && expiresAt !== "never") {
         const expiryDate = new Date(expiresAt);
         if (Number.isNaN(expiryDate.getTime()) || expiryDate.getTime() < Date.now()) {
            return res.status(401).json({ status: "error", message: "API key has expired." });
         }
      }

      // #1335 review P1: the issuer's suspension policy applies to keys too. A banned auth
      // account or a suspended profile refuses this credential — session revocation alone never
      // contained a suspended person's own API key, and the server-side DB operations behind
      // this path bypass the browser RLS gate entirely. The key's stored uid IS the issuer
      // identity: a row without a valid uuid cannot be checked against the suspension policy,
      // so it fails CLOSED (review AI#1: never skip the check on a malformed uid).
      const issuerUid = typeof docData?.uid === 'string'
        && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(docData.uid)
        ? docData.uid : '';
      if (!issuerUid) {
        return res.status(401).json({ status: "error", message: "API key corrupt." });
      }
      {
        const profileState = await db.pool.query<{ status: string | null }>(
          `select data->>'accountStatus' as status from ${db.tableSource('users')} where id = $1`,
          [issuerUid]);
        const suspended = await authUserBanned(issuerUid)
          || profileState.rows[0]?.status === 'suspended';
        if (suspended) {
          return res.status(401).json({
            status: "error",
            message: "This account has been suspended by the platform team.",
          });
        }
      }

      // #941: a person's own account is never managed with a workspace key
      if (isPersonOnlyPath(req.originalUrl || req.url)) {
        return res.status(403).json({ status: "error", message: "Forbidden: account and sign-in actions need the person signed in, not an API key." });
      }

      // Action Scope Matching & Authorization Guard
      const allowedScopes = Array.isArray(docData?.scopes) ? docData.scopes : [];

      const reqScope = requiredApiKeyScope(req.method, req.originalUrl || req.url);
      if (!allowedScopes.includes(reqScope)) {
        return res.status(403).json({
          status: "error",
          message: `Forbidden: This action requires '${reqScope}' scope permission. Currently allowed scopes on this token are: [${allowedScopes.join(', ')}]`
        });
      }

      // True Enterprise Quota Verification (Pre-Flight)
      try {
        const wsRef = db.collection("workspaces").doc(workspaceIdPattern);
        const wsData = (await wsRef.get()).data() || {};
        const bypass = globalAdminConfig.bypassBilling === true
          || await workspaceBillingBypassed(db, wsData, workspaceIdPattern);
        const baseline = wsData.computeCreditBalance !== undefined ? wsData.computeCreditBalance : 100000;
        const currentCredit = await getShardedCounterValue(db, workspaceIdPattern, 'computeCreditBalance', baseline);
        
        if (!bypass && currentCredit <= 0) {
          return res.status(402).json({
            status: "error",
            message: "Payment Required: Workspace compute credit balance depleted. Please recharge your API balance or enable bypass billing."
          });
        }
      } catch (quotaErr) {
        console.error("[Deep Auth] Quota check failed - Denying access (Fail Closed)", quotaErr);
        return res.status(500).json({
          status: "error",
          message: "Internal Authentication Error: Quota verification service is currently unavailable. Please retry in a few moments."
        });
      }

      // Set request user details for request pipeline context
      (req as AuthenticatedRequest).user = {
        uid: docData?.uid || "unknown_developer_uid",
        email: `developer@${BRAND.domain}`,
        email_verified: true,
        displayName: "Developer Key Client",
        developerWorkspaceId: workspaceIdPattern,
        apiKeyName: docData?.name || "Production Integration Key",
        firebase: { sign_in_provider: "custom", identities: {} },
        usedApiKeyId: keyId,
        apiKeyRateLimit: apiKeyLimit(docData?.rateLimitPerMinute)
      } as unknown as AuthUser;

      // Background metrics update (does not block original request response)
      try {
        db.collection("apiKeys").doc(keyId).update({
          lastUsedAt: new Date().toISOString(),
          totalRequests: FieldValue.increment(1)
        }).catch((err: unknown) => console.error("[Deep Auth] Failed incrementing API key metrics: ", err));
      } catch {
        // stats silently fail with safety
      }

      // Z-02: each key has its own limit a minute
      return apiKeyRateLimiter(req, res, next);
    } catch (err) {
      console.error("[Deep Auth] Token verification failure:", err);
      return res.status(500).json({ status: "error", message: `Authentication / Verification failure within ${BRAND_NAME} core.` });
    }
  }

  if (authHeader.startsWith("Bearer ")) {
    const idToken = authHeader.split("Bearer ")[1];
    try {
      // L-85: the recovery-code call is the one that accepts a password-only session (see above).
      const firstStepOnly = acceptsPasswordOnlySession(req.method, req.originalUrl || req.url);
      // Y-30: someone who must still set up two-step login can ask why
      const setupCheck = req.method === 'GET' && req.originalUrl.split('?')[0] === '/api/v1/account/two-step';
      const decodedToken = await verifyIdToken(idToken, { firstStepOnly, setupCheck }) as AuthUser;
      // Re-read the directory for this request, not only when the JWT was verified. A revoked
      // grant cannot survive in req.user, and a newly recorded grant can take effect immediately.
      const effectiveUser = await refreshDirectoryAdminAuthority(getDb(), decodedToken as AuthUser);
      const isAnonymous = effectiveUser.firebase?.sign_in_provider === 'anonymous';
      if (!effectiveUser.email_verified && !isAnonymous) {
        return res.status(403).json({ status: "error", message: "Access Denied: Please verify your email address." });
      }
      (req as AuthenticatedRequest).user = effectiveUser;
      return next();
    } catch (error) {
      if (error instanceof Error && (error as { code?: string }).code === 'auth/two-step-setup-required') {
        return res.status(403).json({ status: "error", code: "two_step_setup_required", message: error.message });
      }
      return res.status(401).json({ status: "error", message: "Unauthorized: Invalid bearer token" });
    }
  }

  return res.status(401).json({ status: "error", message: "Unauthorized: Protocol scheme unsupported." });
};
