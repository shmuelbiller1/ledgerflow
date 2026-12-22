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

export const GiveAccessSchema = z.object({
  email: trimmedText.toLowerCase().email(),
  level: z.enum(["full", "pro", "growth", "tester", "none"]).optional(),
  makeAdmin: optionalBool,
  removeAdmin: optionalBool,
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
  adminError?: string;
}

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

  if (input.makeAdmin || input.removeAdmin) {
    try {
      const role = await setPlatformAdminRole(db, actor, target, {
        makeAdmin: input.makeAdmin, removeAdmin: input.removeAdmin,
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
  app.post("/api/v1/admin/give-access", authenticate, requireAdmin, (_req: express.Request, res: express.Response) => {
    const refusal = legacyGiveAccessRefusal();
    res.status(refusal.status).json(refusal.body);
  });
}
