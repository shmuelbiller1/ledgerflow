import { errorMessage, HttpError, requestUser, type RequestUser } from "../auth/requestUser";
import { trimmedText, nonempty, z } from '../../lib/validation';
import { globalAdminConfig, refreshGlobalAdminConfigIfStale, type ServerContext } from "../http/serverKit";
import { apiAuthenticate } from "../auth/apiAuthenticate";
import express from "express";
import rateLimit from "express-rate-limit";
import { getDb, type Firestore } from "../db/firestore";
import { AccountDeletionBlocked, deleteAccount } from "../services/accountDeletionService";
import { SUPABASE_PROJECT } from "../../config/supabaseProject";
import { authAdmin, hasVerifiedAuthenticator, supabaseUrl } from "../auth/supabaseAuth";
import { safeFetch } from "../utils/safeFetch";
import { recordAuthEvent } from "../services/authAuditService";
import { writeServerAuditLog } from "../services/auditLogService";
import { authAuditRateLimiter, authRateLimiter } from "../middleware/rateLimiters";
import { SharedRateLimiter } from "../middleware/sharedRateLimiter";
import { listAuthSessions, revokeAuthSession } from "../services/authSessionService";
import { getWorkspaceMemberSecurity } from "../services/memberSecurityService";
import { policyAcceptanceRecord, type PolicyAcceptance } from '../../lib/legal/policy';

export interface PasswordSignInProviderResult {
  ok: boolean;
  status: number;
  accessToken?: string;
  refreshToken?: string;
  user?: Record<string, unknown>;
  errorMessage?: string;
}

export type PasswordSignInProvider = (email: string, password: string) => Promise<PasswordSignInProviderResult>;

async function defaultPasswordProvider(email: string, password: string): Promise<PasswordSignInProviderResult> {
  const apikey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || SUPABASE_PROJECT.publishableKey;
  const url = new URL(`${supabaseUrl()}/auth/v1/token?grant_type=password`);
  const res = await safeFetch(url.toString(), {
    allowedHostnames: [url.hostname],
    method: "POST",
    headers: { "Content-Type": "application/json", apikey },
    body: JSON.stringify({ email, password }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok && typeof body.access_token === "string" && typeof body.refresh_token === "string" && body.user && typeof body.user === "object") {
    return { ok: true, status: res.status, accessToken: body.access_token, refreshToken: body.refresh_token, user: body.user as Record<string, unknown> };
  }
  return { ok: false, status: res.status, errorMessage: String(body.msg || body.error_description || body.error || "Invalid login credentials") };
}

let passwordSignInProvider: PasswordSignInProvider = defaultPasswordProvider;

export function setPasswordSignInProviderForTests(provider: PasswordSignInProvider | null): void {
  passwordSignInProvider = provider ?? defaultPasswordProvider;
}

export interface SignUpProviderResult {
  ok: boolean;
  status: number;
  user?: Record<string, unknown>;
  session?: { accessToken: string; refreshToken: string };
  errorMessage?: string;
  code?: string;
}

export type SignUpProvider = (email: string, password: string, redirectTo?: string, policyAcceptance?: PolicyAcceptance) => Promise<SignUpProviderResult>;

/** Reads both GoTrue sign-up shapes: a wrapped `user` with a session, or the user object itself when no session is returned. */
export function signUpProviderResult(ok: boolean, status: number, body: Record<string, unknown>): SignUpProviderResult {
  const wrapped = body.user && typeof body.user === 'object' ? body.user as Record<string, unknown> : null;
  const direct = typeof body.id === 'string' && 'email' in body ? body : null;
  const user = wrapped ?? direct;
  if (ok && user) {
    const accessToken = typeof body.access_token === 'string' ? body.access_token : '';
    const refreshToken = typeof body.refresh_token === 'string' ? body.refresh_token : '';
    return {
      ok: true,
      status,
      user,
      ...(accessToken && refreshToken ? { session: { accessToken, refreshToken } } : {}),
    };
  }
  return {
    ok: false,
    status,
    errorMessage: String(body.msg || body.error_description || body.error || 'Could not create the account'),
    ...(typeof body.error_code === 'string' ? { code: body.error_code } : {}),
  };
}

async function defaultSignUpProvider(email: string, password: string, redirectTo?: string, policyAcceptance: PolicyAcceptance = policyAcceptanceRecord('signup')): Promise<SignUpProviderResult> {
  const apikey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || SUPABASE_PROJECT.publishableKey;
  const url = new URL(`${supabaseUrl()}/auth/v1/signup`);
  if (redirectTo) url.searchParams.set('redirect_to', redirectTo);
  const res = await safeFetch(url.toString(), {
    allowedHostnames: [url.hostname],
    method: "POST",
    headers: { "Content-Type": "application/json", apikey, Authorization: `Bearer ${apikey}` },
    body: JSON.stringify({ email, password, data: { policyAcceptance } }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return signUpProviderResult(res.ok, res.status, body);
}

let signUpProvider: SignUpProvider = defaultSignUpProvider;

export function setSignUpProviderForTests(provider: SignUpProvider | null): void {
  signUpProvider = provider ?? defaultSignUpProvider;
}

async function resolveAccountByEmail(db: Firestore, email: string): Promise<{ uid: string; email?: string } | null> {
  const pool = (db as unknown as { pool?: { query?: (sql: string, p?: unknown[]) => Promise<{ rows: Array<{ id: string; email: string | null }> }> } }).pool;
  if (typeof pool?.query === "function") {
    try {
      const r = await pool.query("select id, email from auth.users where lower(email) = $1 and deleted_at is null order by created_at limit 1", [email]);
      return r.rows[0]?.id ? { uid: r.rows[0].id, email: r.rows[0].email ?? email } : null;
    } catch {
      return null;
    }
  }
  try {
    const snap = await db.collection("users").where("email", "==", email).limit(1).get();
    if (!snap.empty && snap.docs[0]) {
      const d = snap.docs[0].data() as { uid?: unknown; email?: unknown };
      return { uid: typeof d?.uid === "string" && d.uid ? d.uid : snap.docs[0].id, email: typeof d?.email === "string" ? d.email : email };
    }
  } catch {
    // ignore
  }
  return null;
}

function isPersonSignIn(user: RequestUser): boolean {
  return !user.usedApiKeyId && !user.developerWorkspaceId && !user.assistantSandboxId;
}

/** The per-account sign-in counter: a SharedRateLimiter, or a stand-in with the same two calls (tests). */
export type AccountSignInLimiter = Pick<SharedRateLimiter, 'checkAndIncrement' | 'refund'>;

export function registerAuthRoutes(app: express.Express, ctx?: Partial<ServerContext> & { db?: Firestore; accountSignInLimiter?: AccountSignInLimiter }): void {
  const resolveDb = () => ctx?.db ?? getDb();
  const PasswordBody = z.object({ email: trimmedText.email().max(254), password: nonempty.max(1024) }).strict();
  const signInLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many sign-in attempts. Please wait before trying again.", code: "too-many-requests" },
  });

  // S-22: a per-account cap as well, so one account cannot be guessed at from many addresses through this route.
  // Only wrong passwords count (401): a success, a malformed request or the provider being down does not. Unknown
  // emails are capped the same way, so the 429 says nothing about whether an account exists. The provider's own
  // password endpoint (which the browser falls back to) is covered by the provider's rate limits, not by this cap.
  // M3 (#1372): the count is kept in Postgres (rateLimitEntries, the email only as a hash), so every server
  // instance shares it. An attempt takes a slot before the provider is asked and gives it back unless the
  // password was wrong, so parallel guesses cannot slip past the cap. If the count cannot be read, sign-in
  // answers 503 instead of running unlimited.
  let accountLimiter: AccountSignInLimiter | undefined = ctx?.accountSignInLimiter;
  const accountSignInLimiter = (): AccountSignInLimiter => (accountLimiter ??= new SharedRateLimiter({ keyPrefix: 'password-sign-in-account', windowMs: 15 * 60 * 1000, max: 10 }, resolveDb()));
  const tooManyForAccount = { error: "Too many sign-in attempts for this account. Please wait before trying again.", code: "too-many-requests" };

  app.post("/api/v1/auth/password-sign-in", signInLimiter, async (req, res) => {
    const parsed = PasswordBody.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Valid email and password are required." });
    const email = parsed.data.email.toLowerCase();
    const password = parsed.data.password;
    const limiter = accountSignInLimiter();
    const accountKey = `email:${email}`;
    let slot: Awaited<ReturnType<AccountSignInLimiter['checkAndIncrement']>>;
    try {
      slot = await limiter.checkAndIncrement(accountKey);
    } catch {
      // the code tells the browser not to go round this route to the provider: the cap could not be checked
      return res.status(503).json({ error: "Sign-in service is temporarily unavailable.", code: "sign-in-unavailable" });
    }
    if (!slot.allowed) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil((slot.resetTime - Date.now()) / 1000))));
      return res.status(429).json(tooManyForAccount);
    }
    let wrongPassword = false;
    // The answer is worked out first and sent last: the slot is given back BEFORE the response goes out,
    // because a serverless function is not promised to run after it has answered (#1372 M3 audit).
    const [status, body] = await passwordSignIn();
    if (!wrongPassword) await limiter.refund(accountKey, slot.resetTime).catch(() => undefined);
    return res.status(status).json(body);

    async function passwordSignIn(): Promise<[number, Record<string, unknown>]> {
      let out: PasswordSignInProviderResult;
      try {
        out = await passwordSignInProvider(email, password);
      } catch {
        return [503, { error: "Sign-in service is temporarily unavailable." }];
      }
      if (out.ok && out.accessToken && out.refreshToken && out.user) {
        return [200, { access_token: out.accessToken, refresh_token: out.refreshToken, user: out.user }];
      }
      if (out.status === 400 || out.status === 401) {
        wrongPassword = true; // counts even if recording the failed sign-in below throws
        const db = resolveDb();
        const acct = await resolveAccountByEmail(db, email);
        if (acct?.uid) {
          await recordAuthEvent(
            {
              uid: acct.uid,
              email: acct.email || email,
              event: "failed_login",
              ip: req.ip || req.socket.remoteAddress || "unknown",
              userAgent: String(req.headers["user-agent"] || "unknown").slice(0, 300),
              metadata: { source: "password_sign_in" },
            },
            db,
          );
        }
        return [401, { error: "Invalid login credentials", code: "invalid-credential" }];
      }
      if (out.status === 429) {
        return [429, { error: "Too many sign-in attempts. Please wait before trying again.", code: "too-many-requests" }];
      }
      return [503, { error: "Sign-in service is temporarily unavailable." }];
    }
  });

  const signUpSlotRef = (db: Firestore) => db.collection('admins').doc('registrationSlots');
  /** Reserves one account slot in the shared database before the account is made. */
  const reserveSignUpSlot = async (db: Firestore, limit: number): Promise<boolean> => {
    const ref = signUpSlotRef(db);
    let baseline = 0;
    const current = await ref.get();
    if (!current.exists || typeof current.data()?.used !== 'number') {
      baseline = Number((await db.collection('users').count().get()).data().count) || 0;
    }
    return db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      const saved = Number(snap.data()?.used);
      const used = Number.isFinite(saved) && saved >= 0 ? Math.floor(saved) : baseline;
      if (used >= limit) return false;
      tx.set(ref, { used: used + 1, updatedAt: new Date().toISOString() });
      return true;
    });
  };
  /** Gives the slot back only when the provider certainly did not create an account. */
  const releaseSignUpSlot = async (db: Firestore): Promise<void> => {
    const ref = signUpSlotRef(db);
    try {
      await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        const used = Math.floor(Number(snap.data()?.used));
        if (Number.isFinite(used) && used > 0) {
          tx.set(ref, { used: used - 1, updatedAt: new Date().toISOString() });
        }
      });
    } catch {
      // Keeping the slot is the safe answer when the release cannot be saved.
    }
  };

  const SignUpBody = z.object({ email: trimmedText.email().max(254), password: nonempty.max(1024) }).strict();
  const signUpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many sign-up attempts. Please wait before trying again.", code: "too-many-requests" },
  });
  app.post("/api/v1/auth/sign-up", signUpLimiter, async (req, res) => {
    const parsed = SignUpBody.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Valid email and password are required." });
    const email = parsed.data.email.toLowerCase();
    const password = parsed.data.password;
    try {
      await refreshGlobalAdminConfigIfStale();
    } catch {
      // keep the last good limit
    }
    const rawLimit = Number(globalAdminConfig.maxRegistrationLimit);
    const limit = Number.isFinite(rawLimit) && rawLimit >= 0 ? Math.floor(rawLimit) : 100;
    const db = resolveDb();
    let reserved: boolean;
    try {
      reserved = await reserveSignUpSlot(db, limit);
    } catch {
      return res.status(503).json({ error: "Sign-up service is temporarily unavailable.", code: "signup-unavailable" });
    }
    if (!reserved) {
      return res.status(403).json({ error: "Registration is closed at the moment.", code: "registration-closed" });
    }
    const origin = req.get('origin');
    let redirectTo: string | undefined;
    if (origin) {
      try {
        const parsedOrigin = new URL(origin);
        if (parsedOrigin.protocol === 'https:' || parsedOrigin.protocol === 'http:') redirectTo = parsedOrigin.origin;
      } catch {
        // no redirect target
      }
    }
    let out: SignUpProviderResult;
    try {
      out = await signUpProvider(email, password, redirectTo, policyAcceptanceRecord('signup'));
    } catch {
      return res.status(503).json({ error: "Sign-up service is temporarily unavailable.", code: "signup-unavailable" });
    }
    if (out.ok && out.user) {
      return res.status(200).json({ status: 'success', user: out.user, ...(out.session ? { session: out.session } : {}) });
    }
    if (out.status === 400 || out.status === 422 || out.status === 429) {
      await releaseSignUpSlot(db);
      return res.status(out.status).json({ error: out.errorMessage || 'Could not create the account', ...(out.code ? { code: out.code } : {}) });
    }
    return res.status(503).json({ error: "Sign-up service is temporarily unavailable.", code: "signup-unavailable" });
  });

  const RevokeBody = z.object({ sessionId: z.string().uuid().optional() }).strict();
  app.post("/api/v1/auth/revoke-sessions", authRateLimiter, apiAuthenticate, async (req, res) => {
    try {
      const user = requestUser(req);
      const db = resolveDb();
      const parsed = RevokeBody.safeParse(req.body || {});
      if (!parsed.success) return res.status(400).json({ error: "sessionId must be a session id from GET /api/v1/auth/sessions." });
      const { sessionId } = parsed.data;
      const logOwned = async (action: string, entityId: string, details: { description: string; [key: string]: unknown }) => {
        const owned = await db.collection("workspaces").where("uid", "==", user.uid).limit(10).get();
        await Promise.all(
          owned.docs.map(ws =>
            writeServerAuditLog({ workspaceId: ws.id, uid: user.uid, email: user.email, action, entityType: "auth", entityId, details }, { db }),
          ),
        );
      };
      if (sessionId) {
        if (!isPersonSignIn(user)) return res.status(403).json({ error: "Sessions can only be signed out by the person, not by an API key." });
        if (!(await revokeAuthSession(db, user.uid, sessionId))) return res.status(404).json({ error: "No such session." });
        await logOwned("SESSION_REVOKED", sessionId, { description: "Signed out one device", sessionId });
        return res.json({ success: true, sessionId, current: user.session_id === sessionId, message: "That device is signed out." });
      }
      await authAdmin.revokeRefreshTokens(user.uid);
      await logOwned("SESSIONS_REVOKED", user.uid, { description: "Revoked all active sessions and refresh tokens" });
      res.json({ success: true, message: "All active sessions revoked successfully. You will be signed out shortly." });
    } catch (error) {
      console.error("Failed to revoke sessions:", error);
      res.status(500).json({ error: errorMessage(error) || "Failed to revoke sessions" });
    }
  });

  app.get("/api/v1/auth/sessions", apiAuthenticate, authAuditRateLimiter, async (req, res) => {
    try {
      const user = requestUser(req);
      if (!isPersonSignIn(user)) return res.status(403).json({ error: "Sessions can only be listed by the person, not by an API key." });
      const sessions = await listAuthSessions(resolveDb(), user.uid, typeof user.session_id === "string" ? user.session_id : undefined);
      res.json({ status: "success", sessions });
    } catch (error) {
      console.error("Failed to list sessions:", error);
      res.status(500).json({ error: "Failed to list sessions" });
    }
  });

  app.delete("/api/v1/auth/delete-account", authRateLimiter, apiAuthenticate, async (req, res) => {
    try {
      const user = requestUser(req);
      const result = await deleteAccount(getDb(), { uid: user.uid, email: user.email }, uid => authAdmin.deleteUser(uid));
      res.json({ success: true, message: "Account deleted.", ...result });
    } catch (error) {
      if (error instanceof AccountDeletionBlocked) return res.status(409).json({ error: errorMessage(error), workspaces: error.workspaces });
      console.error("Failed to delete account:", error);
      res.status(500).json({ error: errorMessage(error) || "Failed to delete account" });
    }
  });

  const AuditBody = z
    .object({
      event: z.enum(["login", "logout", "token_refresh", "failed_login", "password_reset"]),
      workspaceId: nonempty.max(128).optional(),
      metadata: z
        .record(z.string(), z.union([z.string().max(200), z.number(), z.boolean()]))
        .optional()
        .refine(m => !m || Object.keys(m).length <= 20, "Too many metadata fields"),
    })
    .strict();

  app.post("/api/v1/auth/audit", apiAuthenticate, authAuditRateLimiter, async (req, res) => {
    try {
      const user = requestUser(req);
      const parsed = AuditBody.safeParse(req.body || {});
      if (!parsed.success) return res.status(400).json({ error: parsed.error.issues.map(i => i.message).join(", ") });
      const id = await recordAuthEvent({ uid: user.uid,
        event: parsed.data.event,
        workspaceId: parsed.data.workspaceId,
        ip: req.ip || req.socket.remoteAddress || "unknown",
        userAgent: String(req.headers["user-agent"] || "unknown").slice(0, 300),
        email: user.email,
        metadata: parsed.data.metadata,
        // SEC-12: whether the account has a two-step code now, read by the server (never from the browser)
        ...(parsed.data.event === "login" ? { authenticator: await hasVerifiedAuthenticator(user.uid, { fresh: true }).catch(() => undefined) } : {}),
      });
      res.json({ success: true, id });
    } catch (error) {
      res.status(500).json({ error: errorMessage(error) });
    }
  });

  app.get("/api/v1/auth/login-audits", apiAuthenticate, authAuditRateLimiter, async (req, res) => {
    try {
      const user = requestUser(req);
      const raw = Number(req.query.limit || 25);
      const limit = Number.isFinite(raw) ? Math.max(1, Math.min(100, Math.floor(raw))) : 25;
      const snap = await getDb().collection("loginAudits").where("uid", "==", user.uid).orderBy("timestamp", "desc").limit(limit).get();
      res.json({ status: "success", loginAudits: snap.docs.map(d => ({ id: d.id, ...d.data() })) });
    } catch (error) {
      res.status(500).json({ error: errorMessage(error) });
    }
  });

  app.get("/api/v1/auth/workspaces/:workspaceId/member-security", apiAuthenticate, authAuditRateLimiter, async (req, res) => {
    try {
      const user = requestUser(req);
      if (!isPersonSignIn(user)) return res.status(403).json({ error: "Member security status can only be read by a signed-in person." });
      const members = await getWorkspaceMemberSecurity(getDb(), String(req.params.workspaceId || ""), user);
      res.json({ status: "success", members });
    } catch (error) {
      if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
      console.error("Failed to load workspace member security:", error);
      res.status(500).json({ error: "Failed to load workspace member security" });
    }
  });
}
