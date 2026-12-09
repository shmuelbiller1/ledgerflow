import express from "express";
import { trimmedText, optionalBool, z } from '../../lib/validation';
import { authenticate, requireAdmin, writeAuditLogStrict, handleApiError, sendError } from "../http/serverKit";
import type { AuthenticatedRequest } from "../http/serverKit";
import { getDb } from "../db/firestore";
import type { Firestore } from "../db/firestore";
import { authAdmin } from "../auth/supabaseAuth";

import { BRAND_NAME } from '../../config/brand';
/**
 * ACC-1 (owner, 13 Oct): "Give access". A platform admin types a person's email and picks a level; every
 * workspace that person owns gets it, each with an audit line. Optionally the person is made a platform admin.
 *   full   → free access with no limits (bypassBilling), on the Enterprise plan
 *   pro / growth → that plan, paid as usual (bypassBilling off)
 *   tester → free access with no limits (the audit line says "tester")
 *   none   → back to the Free plan, free access taken away
 */
export const GiveAccessSchema = z.object({
  email: trimmedText.toLowerCase().email(),
  level: z.enum(["full", "pro", "growth", "tester", "none"]).optional(),
  makeAdmin: optionalBool,
  removeAdmin: optionalBool,
}).superRefine((val, ctx) => {
  if (val.makeAdmin && val.removeAdmin) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Cannot grant and remove platform admin in the same request" });
  }
  if (!val.level && !val.removeAdmin) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["level"], message: "Choose an access level or remove platform admin" });
  }
});
export type AccessLevel = NonNullable<z.infer<typeof GiveAccessSchema>["level"]>;

export async function listPlatformAdmins(
  db: Firestore,
): Promise<Array<{ uid: string; email: string; role: "admin"; updatedAt?: string }>> {
  const [adminsSnap, roleUsersSnap] = await Promise.all([
    db.collection("admins").where("isAdmin", "==", true).limit(200).get(),
    db.collection("users").where("role", "==", "admin").limit(200).get(),
  ]);
  const byUid = new Map<string, { uid: string; email: string; role: "admin"; updatedAt?: string }>();
  for (const doc of roleUsersSnap.docs) {
    if (doc.id === "globalConfig") continue;
    const d = doc.data() || {};
    byUid.set(doc.id, {
      uid: doc.id,
      email: typeof d.email === "string" ? d.email : "",
      role: "admin",
      ...(typeof d.updatedAt === "string" ? { updatedAt: d.updatedAt } : {}),
    });
  }
  const missingEmailUids: string[] = [];
  for (const doc of adminsSnap.docs) {
    if (doc.id === "globalConfig") continue;
    const d = doc.data() || {};
    if (d.isAdmin === false) continue;
    const prev = byUid.get(doc.id);
    const email = typeof d.email === "string" && d.email ? d.email : prev?.email || "";
    const updatedAt = typeof d.updatedAt === "string" ? d.updatedAt : prev?.updatedAt;
    byUid.set(doc.id, {
      uid: doc.id,
      email,
      role: "admin",
      ...(updatedAt ? { updatedAt } : {}),
    });
    if (!email) missingEmailUids.push(doc.id);
  }
  if (missingEmailUids.length > 0) {
    const userDocs = await db.getAll(...missingEmailUids.map(uid => db.collection("users").doc(uid)));
    for (const u of userDocs) {
      if (!u.exists) continue;
      const entry = byUid.get(u.id);
      const email = u.data()?.email;
      if (entry && typeof email === "string" && email) entry.email = email;
    }
  }
  return [...byUid.values()].sort((a, b) => (a.email || a.uid).localeCompare(b.email || b.uid));
}

export function workspaceFieldsFor(level: AccessLevel): Record<string, unknown> {
  switch (level) {
    case "full": return { bypassBilling: true, plan: "enterprise" };
    case "tester": return { bypassBilling: true };
    case "pro": return { bypassBilling: false, plan: "pro" };
    case "growth": return { bypassBilling: false, plan: "growth" };
    case "none": return { bypassBilling: false, plan: "free" };
  }
}

export async function giveAccess(
  db: Firestore,
  actor: { uid: string; email: string },
  target: { uid: string; email: string },
  input: { level?: AccessLevel; makeAdmin?: boolean; removeAdmin?: boolean },
): Promise<{ workspaces: { id: string; name: string }[]; madeAdmin: boolean; removedAdmin: boolean; stillBilled: string[] }> {
  if (input.removeAdmin && actor.uid === target.uid) {
    throw Object.assign(new Error("You cannot remove your own platform admin rights"), { status: 400 });
  }
  // owners are the creator (uid) and anyone given the owner role (Codex on #460); ordinary members are left alone
  let ownedDocs = new Map<string, { id: string; ref: ReturnType<ReturnType<Firestore["collection"]>["doc"]>; data: () => Record<string, unknown> }>();
  if (input.level) {
    const [created, joined] = await Promise.all([
      db.collection("workspaces").where("uid", "==", target.uid).get(),
      db.collection("workspaces").where("members", "array-contains", target.uid).get(),
    ]);
    ownedDocs = new Map(created.docs.map(d => [d.id, d]));
    for (const d of joined.docs) {
      const roles = d.data().roles as Record<string, unknown> | undefined;
      if (roles?.[target.uid] === "owner") ownedDocs.set(d.id, d);
    }
  }
  const owned = { docs: [...ownedDocs.values()] };
  const fields = input.level ? workspaceFieldsFor(input.level) : null;
  const now = new Date().toISOString();
  const changed: { id: string; name: string }[] = [];
  const stillBilled: string[] = [];
  // one transaction: every workspace and the admin role change together, or none do (CodeRabbit on #460)
  await db.runTransaction(async t => {
    const userRef = db.collection("users").doc(target.uid);
    const userBefore = (input.makeAdmin || input.removeAdmin) ? (await t.get(userRef)).data() || {} : {};
    const snaps = fields ? await Promise.all(owned.docs.map(doc => t.get(doc.ref))) : [];
    changed.length = 0;
    stillBilled.length = 0;
    if (fields && input.level) {
      for (const [i, snap] of snaps.entries()) {
        if (!snap.exists) continue;
        const doc = owned.docs[i];
        const before = snap.data()!;
        // only fields the database rules already know (lf_guard, Codex on #460); who and when are in the audit line
        const update = { ...fields, updatedAt: now };
        t.update(doc.ref, update);
        await writeAuditLogStrict(actor.uid, actor.email, "ADMIN_ACCESS_GIVEN",
          `Gave ${input.level} access to ${target.email}`, doc.id, before, { ...before, ...update }, t);
        changed.push({ id: doc.id, name: String(before.name || doc.id) });
        // a paid Stripe subscription is not cancelled here: free access is reported as still billed (Codex on #460)
        if (fields.bypassBilling === true && before.stripeSubscriptionId) stillBilled.push(String(before.name || doc.id));
      }
    }
    if (input.makeAdmin) {
      t.set(userRef, { email: target.email, role: "admin", updatedAt: now }, { merge: true });
      // #943 (Gitar): the admins list follows the role, in the same transaction
      t.set(db.collection("admins").doc(target.uid), { uid: target.uid, email: target.email, isAdmin: true, updatedAt: now }, { merge: true });
      await writeAuditLogStrict(actor.uid, actor.email, "ADMIN_USER_UPDATED",
        `Made ${target.email} a platform admin`, "system", userBefore, { ...userBefore, email: target.email, role: "admin" }, t);
    } else if (input.removeAdmin) {
      t.set(userRef, { email: target.email, role: "client", updatedAt: now }, { merge: true });
      t.delete(db.collection("admins").doc(target.uid));
      await writeAuditLogStrict(actor.uid, actor.email, "ADMIN_USER_UPDATED",
        `Removed platform admin rights from ${target.email}`, "system", userBefore, { ...userBefore, email: target.email, role: "client" }, t);
    }
  });
  return { workspaces: changed, madeAdmin: !!input.makeAdmin, removedAdmin: !!input.removeAdmin, stillBilled };
}

/** Compute updated Supabase custom claims (`app_metadata`) for platform-admin grant or revocation. */
export function nextAdminCustomClaims(
  previousClaims: Record<string, unknown>,
  opts: { makeAdmin?: boolean; removeAdmin?: boolean },
): Record<string, unknown> {
  const nextClaims: Record<string, unknown> = { ...previousClaims, admin: Boolean(opts.makeAdmin) };
  if (opts.makeAdmin) {
    nextClaims.role = "admin";
  } else if (opts.removeAdmin && nextClaims.role === "admin") {
    delete nextClaims.role;
  }
  return nextClaims;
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
      // the admin claim is what requireAdmin reads, so it is set first; a failure is reported, not hidden (Codex on #460)
      let adminError: string | undefined;
      const claimChanging = Boolean(input.makeAdmin || input.removeAdmin);
      if (claimChanging) {
        try {
          await authAdmin.setCustomUserClaims(
            target.uid,
            nextAdminCustomClaims(previousClaims, { makeAdmin: input.makeAdmin, removeAdmin: input.removeAdmin }),
          );
        } catch (err) {
          console.warn("[Give access] admin claim:", err);
          if (input.removeAdmin && !input.level) {
            return sendError(res, "The sign-in admin claim could not be removed. Try again.", 502);
          }
          adminError = input.makeAdmin
            ? "Access was given, but the admin rights could not be set. Try again."
            : "Access was updated, but the admin rights could not be removed. Try again.";
        }
      }
      let result;
      try {
        result = await giveAccess(
          getDb(),
          { uid: authReq.user.uid, email: authReq.user.email || "" },
          target,
          {
            ...input,
            makeAdmin: input.makeAdmin && !adminError,
            removeAdmin: input.removeAdmin && !adminError,
          },
        );
      } catch (err) {
        // the database work failed: take back the admin claim set above, so claim and records agree (CodeRabbit on #460)
        if (claimChanging && !adminError) {
          // put back exactly what they had (an existing admin stays one); try three times, and if it still fails
          // say so plainly: the person may now hold admin rights that must be removed by hand (CodeRabbit on #460)
          let restored = false;
          for (let attempt = 0; attempt < 3 && !restored; attempt++) {
            try { await authAdmin.setCustomUserClaims(target.uid, previousClaims); restored = true; }
            catch (undoErr) { console.error(`[Give access] taking back the admin claim, attempt ${attempt + 1}:`, undoErr); }
          }
          if (!restored) {
            return sendError(res, `Access was not saved, and the admin rights change for ${target.email} could not be rolled back. Check the user list now.`, 500);
          }
        }
        throw err;
      }
      res.json({ status: "success", ...result, ...(adminError ? { adminError } : {}) });
    } catch (err) {
      handleApiError(res, err);
    }
  });
}
