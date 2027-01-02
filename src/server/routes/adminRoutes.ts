import { booksCurrency } from '../../lib/bookCurrency';
import { writeServerAuditLog } from "../services/auditLogService";
import { globalAdminConfig, sendError, handleApiError, authenticate, requireAdmin, writeAuditLogStrict } from "../http/serverKit";
import type { AuthenticatedRequest, ServerContext } from "../http/serverKit";
import express from "express";
import type { DocumentData, Firestore } from "../db/firestore";
import { assertPlatformAdminAuthority, type DirectoryAdminUser } from "../../areas/platform/server/platformAdminDirectory";
import { AdminUserUpdateSchema, AdminWorkspaceUpdateSchema, AdminGlobalConfigSchema, AdminWorkspaceDefaultsApplySchema, AdminWorkspaceDefaultsPreviewSchema } from "../../schemas";
import { platformGrantCoversWorkspace } from "../../lib/entitlements";
import { buildWorkspaceTelemetry, workspaceAdminDetail, workspacePage } from "../services/adminTelemetryService";
import { buildAdminAiCosts } from "../../areas/platform/server/adminAiCosts";
import { EmailTestError, emailSendingView, sendTestEmail } from "../../areas/platform/server/emailSending";
import { AuditExportSchema, AuditFilterSchema, auditMetadataCsv, auditQuery, pageLimit, WorkspacePageQuerySchema } from "../services/adminAuditRead";
import { TruthEngine } from "../../modules/integrity/TruthEngine";
import { getDb } from "../db/firestore";
import type { Transaction } from "../db/firestore";
import { authAdmin } from "../auth/supabaseAuth";
import { processAllRecurring } from "../services/recurringService";
import { processErrorDigest } from "../services/errorDigestService";
import { readDbPolicySnapshot, reportDbPolicyComparison } from "../../areas/platform/server/admin/dbPolicyCompare";
import path from "node:path";
import { 
  executeIdempotent, 
  extractCanonicalOperationId, 
  deriveScopedOperationKey,
  requestPayloadHash,
} from "../utils/idempotency";
import { requireSystemJobOrAdmin } from "../auth/systemJobAuth";
import { registerGiveAccessRoutes } from "./giveAccessRoutes";
import { registerAdminDirectoryRoutes } from "./adminDirectoryRoutes";
import { assertPlatformAdminRoleAllowed, assertNotLastPlatformAdmin, stagePlatformAdminRole, syncAdminClaims } from "../services/adminIdentityService";
import { requireAdminStepUp } from "../services/adminStepUpService";
import { asked, logAdminView } from "../services/adminViewLog";

const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The admin middleware is only the request boundary; repeat the directory check in the write transaction. */
async function assertCurrentAdmin(db: Firestore, user: DirectoryAdminUser, t?: Transaction): Promise<void> {
  await assertPlatformAdminAuthority(db, user, t);
}

/** A system job trigger called by an admin (not the cron secret) leaves an actor row (#826). */
async function auditManualTrigger(req: express.Request, action: string, details: string): Promise<void> {
  const user = (req as Partial<AuthenticatedRequest>).user;
  // #943: strict, and before the job runs: an admin's run that cannot be recorded does not run
  if (user?.uid) {
    await writeServerAuditLog({ workspaceId: 'system', uid: user.uid, email: user.email ?? '', action, entityType: 'system', entityId: 'system',
      details: { description: details, before: null, after: null } });
  }
}

/** Routes moved out of server.ts (F-01), registered in the same place and order. */
export function registerAdminRoutes(app: express.Express, ctx: ServerContext): void {
  const { apiLogs } = ctx;
  registerGiveAccessRoutes(app); // ACC-1
  registerAdminDirectoryRoutes(app); // #1335 B1/B2/E1: the one user directory
  // #1335 E14: counts come from the database, every workspace is reachable, unknown stays unknown
  app.get("/api/v1/admin/telemetry", authenticate, requireAdmin, async (req: express.Request, res: express.Response) => {
    try {
      const db = getDb();
      const { search, startAfter, limit } = WorkspacePageQuerySchema.parse(req.query);
      const page = await buildWorkspaceTelemetry(db, apiLogs, { search, startAfter, limit });
      // SF-09: one row for each new search. The open list refreshes every 15 seconds; polling the
      // same search — on its first page or a later one — adds no more rows, while a changed search does.
      if (search && !startAfter) await logAdminView(db, req, `workspace list${asked(req)}`);
      res.json({ status: "success", ...page, liveLogs: apiLogs });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Owner, 27 Dec 2026: real AI provider cost beside charged credits, for LedgerFlow's admins only.
  app.get("/api/v1/admin/ai-costs", authenticate, requireAdmin, async (req: express.Request, res: express.Response) => {
    try {
      const raw = req.query.month;
      if (raw !== undefined && (typeof raw !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(raw))) {
        return sendError(res, 'Invalid month', 400);
      }
      const month = typeof raw === 'string' ? raw : new Date().toISOString().slice(0, 7);
      const db = getDb();
      const report = await buildAdminAiCosts(db, month);
      await logAdminView(db, req, `AI costs${asked(req)}`);
      res.json({ status: "success", ...report });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Owner, 29 Dec 2026: is email sending on, from which address, domain checks, test button, last failures.
  app.get("/api/v1/admin/email-sending", authenticate, requireAdmin, async (req: express.Request, res: express.Response) => {
    try {
      const db = getDb();
      const view = await emailSendingView(db);
      await logAdminView(db, req, `Email sending${asked(req)}`);
      res.json({ status: "success", ...view });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post("/api/v1/admin/email-sending/test", authenticate, requireAdmin, requireAdminStepUp, async (req: express.Request, res: express.Response) => {
    try {
      const user = (req as AuthenticatedRequest).user;
      const result = await sendTestEmail(getDb(), { uid: user.uid, email: user.email });
      res.json({ status: "success", ...result });
    } catch (err) {
      if (err instanceof EmailTestError) return sendError(res, err.message, err.status);
      handleApiError(res, err);
    }
  });

  app.put("/api/v1/admin/workspaces/:workspaceId", authenticate, requireAdmin, requireAdminStepUp, async (req: express.Request, res: express.Response) => {
    try {
      const { workspaceId } = req.params as Record<string, string>;
      const validated = AdminWorkspaceUpdateSchema.parse(req.body);
      // C1/A5: free access is always a grant, with a reason, a person who gave it and an end. Switching a bare flag on
      // here would be access nobody can explain or revoke. Switching it off stays possible.
      if (validated.bypassBilling === true) {
        return sendError(res, 'Give free access with an access grant (Admin, Access grants): it records the reason, the scope and when it ends.', 400);
      }
      const authReq = req as AuthenticatedRequest;
      const db = getDb();
      const rawOpId = extractCanonicalOperationId(req);
      const scopedKey = rawOpId 
        ? deriveScopedOperationKey(workspaceId, 'ADMIN_WORKSPACE_UPDATED', rawOpId)
        : undefined;

      const performMutation = async (t: Transaction) => {
        await assertCurrentAdmin(db, authReq.user, t);
        const wsRef = db.collection("workspaces").doc(workspaceId);
        const wsSnap = await t.get(wsRef);
        if (!wsSnap.exists) throw new Error("Workspace not found");
        
        const before = wsSnap.data()!;
        const updateData = {
          ...validated,
          updatedAt: new Date().toISOString()
        };
        
        t.update(wsRef, updateData);
        
        const auditResult = { ...before, ...updateData };

        await writeAuditLogStrict(
          authReq.user.uid, 
          authReq.user.email!, 
          "ADMIN_WORKSPACE_UPDATED", 
          `Updated workspace ${workspaceId}`, 
          workspaceId,
          before,
          auditResult,
          t
        );

        return auditResult;
      };

      let result;
      if (scopedKey) {
        result = await executeIdempotent(scopedKey, {
          actor: authReq.user.uid,
          workspaceId,
          operationType: 'ADMIN_WORKSPACE_UPDATED',
          payloadHash: requestPayloadHash({ workspaceId, validated }), db,
          shouldReplay: async t => { await assertCurrentAdmin(db, authReq.user, t); return true; },
        }, performMutation);
      } else {
        result = await db.runTransaction(performMutation);
      }

      res.json({ status: "success", data: result });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // --- Global Default Pricing and Billing Overrides ---
  // #1335 B1/E1: GET /api/v1/admin/users moved to adminDirectoryRoutes (registered below) — the
  // complete directory with search, filters, keyset paging and counts has exactly one read path.

  app.put(["/api/v1/admin/users/:userId", "/api/v1/admin/users/:userId/role"], authenticate, requireAdmin, requireAdminStepUp, async (req: express.Request, res: express.Response) => {
    try {
      const { userId } = req.params as Record<string, string>;
      // #943 (Gitar): a person's id is a Supabase user id; any other segment (e.g. `globalConfig`, which
      // shares the admins collection) must never reach the users or admins rows
      if (!USER_ID.test(userId)) return sendError(res, 'Invalid user id', 400);
      const { role } = req.body;
      const ALLOWED_ROLES = ['client', 'admin'];
      if (role !== undefined && !ALLOWED_ROLES.includes(role)) {
        return sendError(res, 'Invalid role', 400);
      }

      const validated = AdminUserUpdateSchema.parse(req.body);
      const authReq = req as AuthenticatedRequest;
      const db = getDb();

      // Role changes go through the one identity service (#1335 C1): directory transaction
      // (profile + admins index + audit row), then the sign-in claim projection (C2).
      if (validated.role !== undefined) {
        const profileEmail = String((await db.collection("users").doc(userId).get()).data()?.email || '');
        let previousClaims: Record<string, unknown> = {};
        let target = { uid: userId, email: profileEmail };
        try {
          const authUser = await authAdmin.getUser(userId);
          previousClaims = authUser.customClaims || {};
          target = { uid: userId, email: profileEmail || authUser.email || '' };
        } catch { /* no auth row yet: the directory still records the role */ }
        const actor = { uid: authReq.user.uid, email: authReq.user.email || '' };
        const opts = validated.role === 'admin' ? { makeAdmin: true } : { removeAdmin: true };
        try {
          assertPlatformAdminRoleAllowed(actor, target, opts);
          if (opts.removeAdmin) await assertNotLastPlatformAdmin(db, target);
          const roleKeyOpId = extractCanonicalOperationId(req);
          const roleScopedKey = roleKeyOpId
            ? deriveScopedOperationKey('system', 'ADMIN_USER_UPDATED', `${userId}:${roleKeyOpId}`)
            : undefined;
          const roleMutation = async (t: Transaction) => {
            await assertCurrentAdmin(db, authReq.user, t);
            return stagePlatformAdminRole(db, t, actor, target, opts);
          };
          const role = roleScopedKey
            ? await executeIdempotent(roleScopedKey, {
                actor: authReq.user.uid,
                workspaceId: 'system',
                operationType: 'ADMIN_USER_UPDATED',
                payloadHash: requestPayloadHash({ userId, role: validated.role }), db,
                shouldReplay: async t => { await assertCurrentAdmin(db, authReq.user, t); return true; },
              }, roleMutation)
            : await db.runTransaction(roleMutation);
          const claimsError = await syncAdminClaims(userId, previousClaims, opts);
          if (claimsError) return sendError(res, claimsError, 502);
          return res.json({ status: "success", data: { userId, role: validated.role, madeAdmin: role.madeAdmin, removedAdmin: role.removedAdmin } });
        } catch (err) {
          if ((err as { status?: number }).status) return handleApiError(res, err);
          throw err;
        }
      }

      // Non-role profile fields (legacy per-user limits, kept for compatibility): one audited update.
      const rawOpId = extractCanonicalOperationId(req);
      const scopedKey = rawOpId
        ? deriveScopedOperationKey('system', 'ADMIN_USER_UPDATED', `${userId}:${rawOpId}`)
        : undefined;

      const performMutation = async (t: Transaction) => {
        await assertCurrentAdmin(db, authReq.user, t);
        const userRef = db.collection("users").doc(userId);
        const userSnap = await t.get(userRef);
        if (!userSnap.exists) {
          const updateData = {
            ...validated,
            role: 'client',
            updatedAt: new Date().toISOString()
          };
          t.set(userRef, updateData, { merge: true });
          // the grant is logged in the same transaction: no audit row, no privilege change (#826)
          await writeAuditLogStrict(authReq.user.uid, authReq.user.email!, "ADMIN_USER_UPDATED", `Created user ${userId}`, 'system', {}, updateData, t);
          return { auditResult: { userId, ...updateData }, before: {}, roleChanged: false, newRole: undefined };
        }

        const before = userSnap.data()!;
        const updateData = {
          ...validated,
          updatedAt: new Date().toISOString()
        };

        t.update(userRef, updateData);

        const auditResult = { userId, ...before, ...updateData };

        // an audit failure rolls the change back rather than committing an unlogged privilege change (#826)
        await writeAuditLogStrict(authReq.user.uid, authReq.user.email!, "ADMIN_USER_UPDATED", `Updated user ${userId}`, 'system',
          before, { ...before, ...updateData }, t);

        return { auditResult, before, roleChanged: false, newRole: undefined };
      };

      let mutationOutput;
      if (scopedKey) {
        mutationOutput = await executeIdempotent(scopedKey, {
          actor: authReq.user.uid,
          workspaceId: 'system',
          operationType: 'ADMIN_USER_UPDATED',
          payloadHash: requestPayloadHash({ userId, validated }), db,
          shouldReplay: async t => { await assertCurrentAdmin(db, authReq.user, t); return true; },
        }, performMutation);
      } else {
        mutationOutput = await db.runTransaction(performMutation);
      }

      res.json({ status: "success", data: mutationOutput?.auditResult || { userId } });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get("/api/v1/admin/audit-logs", authenticate, requireAdmin, async (req: express.Request, res: express.Response) => {
    try {
      const db = getDb();
      const filters = AuditFilterSchema.parse(req.query);
      const snap = await auditQuery(db, filters).limit(filters.limit).get();
      // AUP-19: every row carries its document id (an id stored in the row itself still wins), so an older row
      // written without one is shown instead of making the whole viewer reject the response
      const logs = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      await logAdminView(db, req, `audit log${asked(req)}`);
      
      res.json({ status: "success", logs });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // E14: the metadata of the same rows as a file. What was written about a customer's books (names, amounts,
  // before and after values) is left out, and the file is not made unless the audit trail recorded who took it.
  app.post("/api/v1/admin/audit-logs/export", authenticate, requireAdmin, requireAdminStepUp, async (req: express.Request, res: express.Response) => {
    try {
      const db = getDb();
      const authReq = req as AuthenticatedRequest;
      const { reason, ...filters } = AuditExportSchema.parse(req.body);
      const { csv, rows, truncated } = await auditMetadataCsv(db, filters);
      await writeServerAuditLog({ workspaceId: 'system', uid: authReq.user.uid, email: authReq.user.email || '', action: 'ADMIN_AUDIT_EXPORTED',
        entityType: 'system', entityId: 'auditLogs',
        details: { description: `Exported the metadata of ${rows} audit records: ${reason}`, filters, rows, truncated } }, { db });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="audit-metadata.csv"');
      res.setHeader('X-Truncated', String(truncated));
      res.send(csv);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get("/api/v1/admin/error-logs", authenticate, requireAdmin, async (req: express.Request, res: express.Response) => {
    try {
      const db = getDb();
      const { workspaceId, severity } = req.query;
      const limit = pageLimit.parse(req.query.limit);
      
      let query = db.collection("errorLogs").orderBy("createdAt", "desc");
      if (workspaceId) query = query.where("workspaceId", "==", workspaceId);
      if (severity) query = query.where("severity", "==", severity);
      
      const snap = await query.limit(limit).get();
      const logs = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      await logAdminView(db, req, `error log${asked(req)}`);
      res.json({ status: "success", logs });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // Scheduled Recurring Processing Endpoint (Authenticated via Admin or System Secret)
  app.post("/api/v1/system/recurring/process", requireSystemJobOrAdmin, async (req: express.Request, res: express.Response) => {
    try {
      await auditManualTrigger(req, "SYSTEM_RECURRING_TRIGGERED", "Ran recurring processing by hand");
      const result = await processAllRecurring();
      res.json({ status: "success", data: result });
    } catch (err) {
      console.error("[System Cron] Recurring processing failed:", err);
      res.status(500).json({ status: "error", message: "Recurring processing failed." });
    }
  });

  // System Telemetry Error Digest Endpoint (Scheduled cron or admin manual trigger)
  app.post("/api/v1/system/telemetry/errors/digest", requireSystemJobOrAdmin, async (req: express.Request, res: express.Response) => {
    try {
      const hoursBack = req.body?.hoursBack ? Number(req.body.hoursBack) : 24;
      const recipientEmail = req.body?.recipientEmail ? String(req.body.recipientEmail) : undefined;
      const workspaceId = req.body?.workspaceId ? String(req.body.workspaceId) : undefined;
      const forceSendZero = Boolean(req.body?.forceSendZero);
      await auditManualTrigger(req, "SYSTEM_ERROR_DIGEST_TRIGGERED", "Ran the error digest by hand");

      const result = await processErrorDigest({ hoursBack, recipientEmail, workspaceId, forceSendZero });
      res.json({ status: "success", data: result });
    } catch (err) {
      console.error("[System Cron] Error digest job failed:", err);
      res.status(500).json({ status: "error", message: "Error digest failed." });
    }
  });

  // Phase 5 live-drift read-only check: system_job platform.db_policy.compare.
  app.post("/api/v1/system/db-policy/compare", requireSystemJobOrAdmin, async (req: express.Request, res: express.Response) => {
    try {
      const workspaceId = req.body?.workspaceId ? String(req.body.workspaceId).trim() : '';
      if (!workspaceId) return sendError(res, 'workspaceId is required', 400);
      await auditManualTrigger(req, 'SYSTEM_DB_POLICY_COMPARE_TRIGGERED', 'Ran the database policy comparison by hand');
      const db = getDb();
      const snapshotPath = path.resolve(process.cwd(), 'docs/security/db-policy.snapshot.json');
      const result = await reportDbPolicyComparison({
        db,
        queryable: db.pool,
        workspaceId,
        expected: readDbPolicySnapshot(snapshotPath),
        now: Date.now(),
        snapshotSource: 'docs/security/db-policy.snapshot.json',
      });
      res.json({ status: 'success', data: result });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get("/api/v1/admin/global-config", authenticate, requireAdmin, async (req: express.Request, res: express.Response) => {
    try {
      res.json({
        status: "success",
        globalAdminConfig
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.put("/api/v1/admin/global-config", authenticate, requireAdmin, requireAdminStepUp, async (req: express.Request, res: express.Response) => {
    try {
      const validated = AdminGlobalConfigSchema.parse(req.body);
      const authReq = req as AuthenticatedRequest;
      const db = getDb();
      const rawOpId = extractCanonicalOperationId(req);
      const scopedKey = rawOpId 
        ? deriveScopedOperationKey('system', 'ADMIN_GLOBAL_CONFIG_UPDATED', rawOpId)
        : undefined;

      const performMutation = async (t: Transaction) => {
        await assertCurrentAdmin(db, authReq.user, t);
        const configRef = db.collection("admins").doc("globalConfig");
        const configSnap = await t.get(configRef);
        
        const before = configSnap.exists ? configSnap.data() : globalAdminConfig;
        const newConfig = {
          ...validated,
          updatedAt: new Date().toISOString()
        };
        
        t.set(configRef, newConfig, { merge: true });
        
        await writeAuditLogStrict(
          authReq.user.uid, 
          authReq.user.email!, 
          "ADMIN_GLOBAL_CONFIG_UPDATED", 
          `Updated global admin config`, 
          'system',
          before,
          newConfig,
          t
        );

        return newConfig;
      };

      let result;
      if (scopedKey) {
        result = await executeIdempotent(scopedKey, {
          actor: authReq.user.uid,
          workspaceId: 'system',
          operationType: 'ADMIN_GLOBAL_CONFIG_UPDATED',
          payloadHash: requestPayloadHash({ validated }), db,
          shouldReplay: async t => { await assertCurrentAdmin(db, authReq.user, t); return true; },
        }, performMutation);
      } else {
        result = await db.runTransaction(performMutation);
      }

      Object.assign(globalAdminConfig, result);
      res.json({ status: "success", data: result });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // --- #1335 B5: workspace detail and global policy defaults ---
  // The defaults apply is strictly scoped to the operational policy fields (AdminWorkspaceDefaultsSchema):
  // plan (the paid subscription), computeCreditBalance (balances), maxSeats (seats) and the grant ledger
  // are not part of the schema, so applying defaults can never overwrite them.

  const WORKSPACE_DEFAULTS_DOC = "workspaceDefaults";
  const DEFAULT_FIELDS = ["concurrentUserLimit", "apiQuotaMonthlyLimitCents", "creditCostMultiplier", "quotaCentsMultiplier", "customKeyCreditCharge", "customKeyCentsCharge", "freeWorkspaceTxCap"] as const;

  const fallbackWorkspaceDefaults = () => ({
    concurrentUserLimit: 50,
    apiQuotaMonthlyLimitCents: 0,
    creditCostMultiplier: globalAdminConfig.creditCostMultiplier,
    quotaCentsMultiplier: globalAdminConfig.quotaCentsMultiplier,
    customKeyCreditCharge: globalAdminConfig.customKeyCreditCharge,
    customKeyCentsCharge: globalAdminConfig.customKeyCentsCharge,
    freeWorkspaceTxCap: globalAdminConfig.freeWorkspaceTxCap,
  });
  type WorkspaceDefaultValues = Partial<Record<(typeof DEFAULT_FIELDS)[number], number>>;

  const previewWorkspaceDefaults = async (db: ReturnType<typeof getDb>, defaults: WorkspaceDefaultValues, startAfter?: string) => {
    // A page is as many workspaces as one apply accepts. Missing values are differences too: apply would set them.
    const { rows, total, nextStartAfter } = await workspacePage(db, { startAfter, limit: 100 });
    const workspaces = rows.map(({ id, data }) => {
      const diffs = DEFAULT_FIELDS
        .filter(f => defaults[f] !== undefined && data[f] !== defaults[f])
        .map(f => ({ field: f, current: data[f] === undefined ? null : data[f], default: defaults[f] }));
      return { id, name: data.name || "Unnamed workspace", diffs };
    });
    return { workspaces, total, nextStartAfter };
  };

  app.get("/api/v1/admin/workspaces/:workspaceId", authenticate, requireAdmin, async (req: express.Request, res: express.Response) => {
    try {
      const { workspaceId } = req.params as Record<string, string>;
      const db = getDb();
      const detail = await workspaceAdminDetail(db, workspaceId);
      if (!detail) return res.status(404).json({ status: "error", message: "Workspace not found" });
      const { ownerGrants, ...shown } = detail;
      // A platform-wide grant covers only its owner's workspaces, not every workspace on the platform.
      // Include creator and co-owner grants, exclude ended grants, and honor explicit selections.
      const now = new Date();
      const grants = ownerGrants.filter(g => platformGrantCoversWorkspace(g, { uid: g.uid, id: workspaceId }, now));
      await logAdminView(db, req, `workspace ${workspaceId}`);
      res.json({ status: "success", ...shown, grants });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get("/api/v1/admin/workspace-defaults", authenticate, requireAdmin, async (req: express.Request, res: express.Response) => {
    try {
      const db = getDb();
      const defaultsDoc = await db.collection("admins").doc(WORKSPACE_DEFAULTS_DOC).get();
      const defaults = { ...fallbackWorkspaceDefaults(), ...(defaultsDoc.exists ? defaultsDoc.data() : {}) } as WorkspaceDefaultValues;
      res.json({ status: "success", defaults, ...await previewWorkspaceDefaults(db, defaults) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post("/api/v1/admin/workspace-defaults/preview", authenticate, requireAdmin, requireAdminStepUp, async (req: express.Request, res: express.Response) => {
    try {
      const validated = AdminWorkspaceDefaultsPreviewSchema.parse(req.body);
      const page = await previewWorkspaceDefaults(getDb(), validated.defaults, validated.startAfter);
      res.json({ status: "success", defaults: validated.defaults, ...page });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.put("/api/v1/admin/workspace-defaults", authenticate, requireAdmin, requireAdminStepUp, async (req: express.Request, res: express.Response) => {
    try {
      const validated = AdminWorkspaceDefaultsApplySchema.parse(req.body);
      const authReq = req as AuthenticatedRequest;
      const db = getDb();
      const rawOpId = extractCanonicalOperationId(req);
      const scopedKey = rawOpId
        ? deriveScopedOperationKey('system', 'ADMIN_WORKSPACE_DEFAULTS_APPLIED', rawOpId)
        : undefined;

      const performMutation = async (t: Transaction) => {
        await assertCurrentAdmin(db, authReq.user, t);
        const defaultsRef = db.collection("admins").doc(WORKSPACE_DEFAULTS_DOC);
        // Real transactions require every read before the first write. Read the saved defaults and
        // every target now; the audit and the per-target diff both use these committed values.
        const defaultsSnap = await t.get(defaultsRef);
        const previousDefaultsData = { ...fallbackWorkspaceDefaults(), ...(defaultsSnap.exists ? defaultsSnap.data() || {} : {}) };
        const nextDefaultsData = { ...previousDefaultsData, ...validated.defaults };
        const previousDefaults = Object.fromEntries(DEFAULT_FIELDS.map(f => [f, previousDefaultsData[f] ?? null]));
        const nextDefaults = Object.fromEntries(DEFAULT_FIELDS.map(f => [f, nextDefaultsData[f] ?? null]));
        const beforeTargets: Array<{ id: string; exists: boolean; data: DocumentData }> = [];
        for (const wsId of validated.workspaceIds) {
          const snap = await t.get(db.collection("workspaces").doc(wsId));
          beforeTargets.push({ id: wsId, exists: snap.exists, data: snap.data() || {} });
        }

        const updated: Array<{ id: string; fields: string[] }> = [];
        const skipped: Array<{ id: string; reason: string }> = [];
        const changes: Array<{ id: string; patch: Record<string, unknown> }> = [];
        const providedFields = DEFAULT_FIELDS.filter(f => validated.defaults[f] !== undefined);
        for (const target of beforeTargets) {
          if (!target.exists) { skipped.push({ id: target.id, reason: "workspace not found" }); continue; }
          if (providedFields.length === 0) { skipped.push({ id: target.id, reason: "no default fields provided" }); continue; }
          const patch: Record<string, unknown> = {};
          for (const f of providedFields) {
            if (target.data[f] !== validated.defaults[f]) patch[f] = validated.defaults[f];
          }
          if (Object.keys(patch).length === 0) {
            skipped.push({ id: target.id, reason: "already matches the proposed defaults" });
            continue;
          }
          changes.push({ id: target.id, patch });
          updated.push({ id: target.id, fields: Object.keys(patch) });
        }

        const nowIso = new Date().toISOString();
        t.set(defaultsRef, { ...validated.defaults, updatedAt: nowIso }, { merge: true });
        for (const change of changes) {
          await t.update(db.collection("workspaces").doc(change.id), { ...change.patch, updatedAt: nowIso });
        }
        const beforeWorkspaces = beforeTargets.map(target => ({
          id: target.id,
          exists: target.exists,
          values: Object.fromEntries(DEFAULT_FIELDS.map(f => [f, target.data[f] ?? null])),
        }));
        await writeAuditLogStrict(
          authReq.user.uid,
          authReq.user.email!,
          "ADMIN_WORKSPACE_DEFAULTS_APPLIED",
          `Applied workspace policy defaults to ${updated.length} workspace(s)`,
          'system',
          { defaults: previousDefaults, workspaces: beforeWorkspaces },
          { defaults: nextDefaults, updated, skipped, workspaces: changes },
          t
        );
        return { updated, skipped };
      };

      let result;
      if (scopedKey) {
        result = await executeIdempotent(scopedKey, {
          actor: authReq.user.uid,
          workspaceId: 'system',
          operationType: 'ADMIN_WORKSPACE_DEFAULTS_APPLIED',
          payloadHash: requestPayloadHash({ defaults: validated.defaults, workspaceIds: validated.workspaceIds }),
          db,
          shouldReplay: async t => { await assertCurrentAdmin(db, authReq.user, t); return true; },
        }, performMutation);
      } else {
        result = await db.runTransaction(performMutation);
      }

      res.json({ status: "success", data: result });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post("/api/v1/admin/integrity/orphan-scan", authenticate, requireAdmin, requireAdminStepUp, async (req: express.Request, res: express.Response) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const workspaceId = (req.body.workspaceId as string) || (authReq.query?.workspaceId as string) || authReq.user?.developerWorkspaceId;
      if (!workspaceId) {
        return res.status(400).json({ status: "error", message: "Missing workspaceId" });
      }
      await writeServerAuditLog({ workspaceId, uid: authReq.user.uid, email: authReq.user.email ?? '', action: "ADMIN_ORPHAN_SCAN", entityType: 'system',
        entityId: workspaceId, details: { description: `Ran an orphan scan on ${workspaceId}`, before: null, after: null } });
      const db = getDb();
      // The admin route is already guarded by authenticate + requireAdmin + step-up; an integrity
      // scan reads the named books without requiring the operator to be a workspace member.
      const accountsSnap = await db.collection("chartAccounts").where("workspaceId", "==", workspaceId).get();
      const accounts = accountsSnap.docs.map(doc => ({ id: doc.id, ...doc.data() })) as never[];
      const transactions: Array<Record<string, unknown>> = [];
      const txStream = db.collection("transactions").where("workspaceId", "==", workspaceId).stream();
      for await (const chunk of txStream as AsyncIterable<{ id: string; data: () => DocumentData }>) {
        transactions.push({ ...chunk.data(), id: chunk.id });
      }
      const homeCurrency = booksCurrency((await db.collection('workspaces').doc(workspaceId).get()).data());
      const scanResult = TruthEngine.scanOrphanedAccountReferences(accounts, transactions as never, homeCurrency);
      res.json({
        status: "success",
        workspaceId,
        scannedAt: new Date().toISOString(),
        ...scanResult
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });
}
