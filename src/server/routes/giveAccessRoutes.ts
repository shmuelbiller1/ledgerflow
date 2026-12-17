import express from "express";
import { trimmedText, optionalBool, z } from '../../lib/validation';
import { authenticate, requireAdmin, handleApiError, sendError } from "../http/serverKit";
import type { AuthenticatedRequest } from "../http/serverKit";
import { getDb } from "../db/firestore";
import type { Firestore } from "../db/firestore";
import { authAdmin } from "../auth/supabaseAuth";
import {
  applyPlanOverride,
  createPlatformGrant,
} from "../services/platformGrantService";
import {
  adminIdentityStatus,
  listPlatformAdmins,
  nextAdminCustomClaims,
  setPlatformAdminRole,
  syncAdminClaims,
} from "../services/adminIdentityService";

import { extractCanonicalOperationId } from "../utils/idempotency";
import { BRAND_NAME } from '../../config/brand';

/**
 * ACC-1 (owner, 13 Oct): "Give access". A platform admin types a person's email and picks a level.
 * #1335 (C1): this route is now a compatibility adapter over the one authoritative services —
 *   full / tester → a durable platform grant (platformGrantService), which materialises the
 *                    workspace fields every legacy gate reads (bypassBilling / plan);
 *   pro / growth / none → an explicit plan override (applyPlanOverride), which also revokes any
 *                    active grant so the two can never disagree;
 *   makeAdmin / removeAdmin → the platform-admin directory write (adminIdentityService), then the
 *                    sign-in claim projection (reported, never required for the directory to hold).
 *   Every workspace change keeps its audit line; a paid Stripe subscription is never cancelled here.
 */
export const GiveAccessSchema = z.object({
  email: trimmedText.toLowerCase().email(),
  level: z.enum(["full", "pro", "growth", "tester", "none"]).optional(),
  makeAdmin: optionalBool,
  removeAdmin: optionalBool,
  // Stable operation identity (review P2): one id per form submission, reused on retry, so a lost
  // response replays the committed grant instead of creating a duplicate.
  operationId: z.string().trim().min(8).max(64).optional(),
}).superRefine((val, ctx) => {
  if (val.makeAdmin && val.removeAdmin) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Cannot grant and remove platform admin in the same request" });
  }
  if (!val.level && !val.removeAdmin && !val.makeAdmin) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["level"], message: "Choose an access level or a platform-admin change" });
  }
});
export type AccessLevel = NonNullable<z.infer<typeof GiveAccessSchema>["level"]>;

// The directory listing and the claim projection live with the other identity services (#1335 C1);
// re-exported here because existing callers and tests import them from this module.
export { listPlatformAdmins, nextAdminCustomClaims };

export function workspaceFieldsFor(level: AccessLevel): Record<string, unknown> {
  switch (level) {
    case "full": return { bypassBilling: true, plan: "enterprise" };
    case "tester": return { bypassBilling: true };
    case "pro": return { bypassBilling: false, plan: "pro" };
    case "growth": return { bypassBilling: false, plan: "growth" };
    case "none": return { bypassBilling: false, plan: "free" };
  }
}

export interface GiveAccessResult {
  workspaces: { id: string; name: string }[];
  madeAdmin: boolean;
  removedAdmin: boolean;
  stillBilled: string[];
  /** The access change failed after (or without) a role change that did apply — exact, never silent (C5). */
  adminError?: string;
}

/**
 * Give or take access, then optionally the platform-admin role. The access change runs first and
 * must succeed before the role change is attempted, so a failure aborts with nothing half-done; a
 * role change that fails after the access change is reported in `adminError` (the access change
 * stands and says so). The directory (role + admins index + audit) commits in one transaction; the
 * sign-in claim is a projection synced afterwards by the route (C2).
 */
export async function giveAccess(
  db: Firestore,
  actor: { uid: string; email: string },
  target: { uid: string; email: string },
  input: { level?: AccessLevel; makeAdmin?: boolean; removeAdmin?: boolean; operationId?: string },
): Promise<GiveAccessResult> {
  if (input.removeAdmin && actor.uid === target.uid) {
    throw Object.assign(new Error("You cannot remove your own platform admin rights"), { status: 400 });
  }

  const result: GiveAccessResult = { workspaces: [], madeAdmin: false, removedAdmin: false, stillBilled: [] };

  // 1. Access level (a failure here aborts before any role change)
  if (input.level === "full" || input.level === "tester") {
    const granted = await createPlatformGrant(db, actor, {
      uid: target.uid,
      email: target.email,
      kind: input.level === "tester" ? "tester" : "complimentary",
      ...(input.level === "full" ? { level: "full" as const } : {}),
      scope: "all_owned_workspaces",
      reason: `Give access: ${input.level}`,
      ...(input.operationId ? { operationId: input.operationId } : {}),
    });
    result.workspaces = granted.workspaces;
    result.stillBilled = granted.stillBilled;
  } else if (input.level) {
    const fields = workspaceFieldsFor(input.level);
    const overridden = await applyPlanOverride(db, actor, target,
      { bypassBilling: fields.bypassBilling === true, plan: String(fields.plan || "free") },
      `Give access: ${input.level}`,
      input.operationId);
    result.workspaces = overridden.workspaces;
    result.stillBilled = overridden.stillBilled;
  }

  // 2. Platform-admin directory (its own atomic transaction; a failure is reported, access stands)
  if (input.makeAdmin || input.removeAdmin) {
    try {
      const role = await setPlatformAdminRole(db, actor, target, {
        makeAdmin: input.makeAdmin, removeAdmin: input.removeAdmin,
        // One operation identity for the WHOLE submission (review P1): a retried request replays
        // the recorded role outcome instead of running the mutation again.
        ...(input.operationId ? { operationId: input.operationId } : {}),
      });
      result.madeAdmin = role.madeAdmin;
      result.removedAdmin = role.removedAdmin;
    } catch (err) {
      result.madeAdmin = false;
      result.removedAdmin = false;
      result.adminError = err instanceof Error ? err.message : "Platform admin rights could not be changed";
    }
  }
  return result;
}

export function registerGiveAccessRoutes(app: express.Express): void {
  app.post("/api/v1/admin/give-access", authenticate, requireAdmin, async (req: express.Request, res: express.Response) => {
    try {
      const input = GiveAccessSchema.parse(req.body);
      const authReq = req as AuthenticatedRequest;
      let target: { uid: string; email: string };
      let previousClaims: Record<string, unknown> = {};
      try {
        const user = await authAdmin.getUserByEmail(input.email);
        target = { uid: user.uid, email: input.email };
        previousClaims = user.customClaims || {};
      } catch (err) {
        // only "no such account" is a 404; a lookup that fails for another reason goes to the error handler (CodeRabbit on #460)
        if ((err as { code?: string })?.code === "auth/user-not-found") return sendError(res, `No ${BRAND_NAME} account uses this email`, 404);
        throw err;
      }
      if (input.removeAdmin && target.uid === authReq.user.uid) {
        return sendError(res, "You cannot remove your own platform admin rights", 400);
      }

      // directory first (giveAccess), then the claim projection — a claim failure is reported and
      // repaired on retry; requireAdmin reads the directory, so access is never left inconsistent (C2)
      const operationId = extractCanonicalOperationId(req) ?? input.operationId;
      const result = await giveAccess(
        getDb(),
        { uid: authReq.user.uid, email: authReq.user.email || "" },
        target,
        { ...input, ...(operationId ? { operationId } : {}) },
      );
      // An admin-only change that did not COMMIT is a FAILED request, not a success (review P1):
      // the panel reads res.ok alone, so a swallowed directory failure would tell the operator
      // access was removed while the person is still a platform admin. A claim-projection warning
      // after a committed directory write stays a success with adminError, as before.
      const adminOnly = !input.level && (input.makeAdmin === true || input.removeAdmin === true);
      const adminChangeCommitted = result.madeAdmin === true || result.removedAdmin === true;
      if (adminOnly && result.adminError && !adminChangeCommitted) {
        return sendError(res, result.adminError, 500);
      }
      let adminError = result.adminError;
      if (!adminError && (input.makeAdmin || input.removeAdmin) && (result.madeAdmin || result.removedAdmin)) {
        // Replay-safe projection (review P1): push the claim only while the DIRECTORY still agrees
        // with the recorded outcome — a retried operation must not re-admin someone another
        // operator removed, nor strip a role that was re-granted after this request recorded it.
        const dirNow = await adminIdentityStatus(getDb(), target.uid);
        const dirIsAdmin = dirNow.index || dirNow.role === "admin";
        const outcomeIsAdmin = result.madeAdmin === true;
        if (dirIsAdmin === outcomeIsAdmin) {
          adminError = await syncAdminClaims(target.uid, previousClaims, {
            makeAdmin: input.makeAdmin, removeAdmin: input.removeAdmin,
          });
        }
      }
      res.json({ status: "success", ...result, ...(adminError ? { adminError } : {}) });
    } catch (err) {
      handleApiError(res, err);
    }
  });
}
