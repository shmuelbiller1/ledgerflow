import express from "express";
import { trimmedText, optionalBool, z } from '../../lib/validation';
import { authenticate, requireAdmin } from "../http/serverKit";
import type { Firestore } from "../db/firestore";
import {
  applyPlanOverride,
  createPlatformGrant,
} from "../services/platformGrantService";
import {
  listPlatformAdmins,
  nextAdminCustomClaims,
  setPlatformAdminRole,
} from "../services/adminIdentityService";
import { legacyGiveAccessRefusal } from "../services/legacyGiveAccessCompat";
import { requireAdminStepUp } from "../services/adminStepUpService";

/**
 * ACC-1 (owner, 13 Oct): "Give access".
 * #1335 B6/C7: the HTTP route is RETIRED (410 Gone, no writes; see registerGiveAccessRoutes).
 * `giveAccess()` remains only as a deprecated in-process adapter over the authoritative services
 * for compatibility tests; no route or UI calls it. Canonical paths:
 *   full / tester → platformGrantService; pro / growth / none → applyPlanOverride;
 *   makeAdmin / removeAdmin → adminIdentityService. Paid Stripe facts are never cancelled here.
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
  // B6/C7 (#1335): the legacy write path is retired; every request gets a canonical 410 refusal
  // and nothing is read, written or audited. Authentication/admin checks still run first.
  app.post("/api/v1/admin/give-access", authenticate, requireAdmin, requireAdminStepUp, (_req: express.Request, res: express.Response) => {
    const refusal = legacyGiveAccessRefusal();
    res.status(refusal.status).json(refusal.body);
  });
}
