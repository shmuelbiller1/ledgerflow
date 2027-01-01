import { handleApiError, authenticate } from "../http/serverKit";
import type { AuthenticatedRequest, ServerContext } from "../http/serverKit";
import type { RequestUser } from "../auth/requestUser";
import { requireWorkspaceRole } from "./workspaceRoutes";
import express from "express";
import { getDb, isWorkspaceMemberData, type Firestore } from "../db/firestore";
import { refreshDirectoryAdminAuthority } from '../../areas/platform/server/platformAdminDirectory';
import { openApiDocument } from "../openapi";
import { executeCommand } from "../utils/commandExecutor";
import { apiKeyProvisionCommand, apiKeyRenameCommand, apiKeyRevokeCommand, apiKeyRevokePersonalCommand, userAiKeyRemoveCommand, userAiKeySetCommand } from "../commands/apiKeys";
import { maybeScheduleOpportunisticOutboxSweep } from "../events/outboxDispatcher";
import { listWebhookDeliveries, listWebhookSubscriptions } from "../events/webhookDeliveryService";
import { listIntegrationConnections, type IntegrationProvider } from "../integrations/connectionVault";
import { resolveInternalIdForExternalEntity, type ExternalLinkEntityType } from "../integrations/externalLinks";
import { connectedPaymentAccount } from "../services/onlinePaymentAccount";
import { paymentsReady } from "../services/stripeService";
import { listIntegrationSyncRuns, listSyncExceptions, redactSyncExceptionForClient } from "../integrations/syncQuarantine";

/** The db surface `renameKeyLookup` needs, so a test can pass a fake. */
type KeyLookupDb = {
  collection(name: string): { doc(id: string): { get(): Promise<{ exists: boolean; data(): unknown }> } };
};

/**
 * K1 (OPEN-3121): whether this caller may learn the key exists at all. The route used to read the key first
 * and only then let the command runner check membership, so an id that existed in someone else's workspace
 * answered 403 while an unknown id answered 404 — an existence oracle across workspaces. Outside the key's
 * workspace (or a workspace that is gone) the answer is the same 404 as a missing id; members proceed to the
 * command, which keeps the owner-role check and its own 404 for a key that moved between the read and the write.
 */
export async function renameKeyLookup(
  db: KeyLookupDb,
  user: RequestUser,
  keyId: string,
): Promise<{ status: 404 } | { status: 'run'; workspaceId: string }> {
  // A stale bearer claim must not turn a foreign key into a distinguishable 403 after this lookup.
  // The command runner repeats the authority check for the actual write; this read only hides foreign ids.
  const effectiveUser = await refreshDirectoryAdminAuthority(db as unknown as Firestore, user);
  const keyDoc = await db.collection('apiKeys').doc(keyId).get();
  // a key made before keys belonged to a workspace has no owner role to check: it keeps its name — as far as
  // this route answers, it is not found
  const workspaceId = keyDoc.exists ? (keyDoc.data() as { workspaceId?: unknown } | null | undefined)?.workspaceId : undefined;
  if (!workspaceId) return { status: 404 };
  const wsDoc = await db.collection('workspaces').doc(String(workspaceId)).get();
  if (!wsDoc.exists || !isWorkspaceMemberData(wsDoc.data() as Record<string, unknown> | null | undefined, effectiveUser, String(workspaceId))) {
    return { status: 404 };
  }
  return { status: 'run', workspaceId: String(workspaceId) };
}

/**
 * K1 (OPEN-3121) for revoke: a missing key, a key in another workspace, and a workspace that is gone all
 * answer 404. A member of the key's workspace proceeds to the owner check (403 for a non-owner). A key
 * made before keys belonged to a workspace keeps its maker-only route.
 */
export async function revokeKeyLookup(
  db: KeyLookupDb,
  user: RequestUser,
  keyId: string,
): Promise<{ status: 404 } | { status: 'workspace'; workspaceId: string } | { status: 'personal' }> {
  // Use the current directory projection here as well as in renameKeyLookup. Otherwise a revoked
  // admin's stale bearer claim can make a foreign key answer differently from a missing one.
  const effectiveUser = await refreshDirectoryAdminAuthority(db as unknown as Firestore, user);
  const keyDoc = await db.collection('apiKeys').doc(keyId).get();
  if (!keyDoc.exists) return { status: 404 };
  const workspaceId = (keyDoc.data() as { workspaceId?: unknown } | null | undefined)?.workspaceId;
  if (!workspaceId) return { status: 'personal' };
  const wsDoc = await db.collection('workspaces').doc(String(workspaceId)).get();
  if (!wsDoc.exists || !isWorkspaceMemberData(wsDoc.data() as Record<string, unknown> | null | undefined, effectiveUser, String(workspaceId))) {
    return { status: 404 };
  }
  return { status: 'workspace', workspaceId: String(workspaceId) };
}

/** Routes moved out of server.ts (F-01), registered in the same place and order. */
export function registerApiKeysRoutes(app: express.Express, _ctx: ServerContext): void {
  // Z-01: the API described for tools (OpenAPI 3.1), built from the schemas the server checks with
  app.get("/api/v1/openapi.json", (_req: express.Request, res: express.Response) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.json(openApiDocument());
  });

  // --- API Key Management endpoints ---
  // Z-01/Z-02, AUD-09 step 3: the command owns the schema, the owner check and the audit line; the
  // key's secret is shown once and never recorded. These addresses keep their legacy answers.
  app.post("/api/v1/keys/provision", authenticate, requireWorkspaceRole(['owner']), async (req: express.Request, res: express.Response) => {
    await executeCommand(req, res, {
      definition: apiKeyProvisionCommand,
      workspaceId: String((req.body as { workspaceId?: unknown } | undefined)?.workspaceId || ''),
      input: req.body,
      formatResponse: (outcome) => {
        if (outcome.ok) {
          const key = (outcome.data as { key: { keyId: string; name: string; scopes: string[]; expiresAt: string; createdAt: string; rateLimitPerMinute: number } }).key;
          const apiKey = (outcome.data as { apiKey?: string } & Record<string, unknown>).apiKey as string;
          return {
            status: 201,
            body: {
              status: 'success',
              apiKey,
              key: { id: key.keyId, name: key.name, scopes: key.scopes, expiresAt: key.expiresAt, createdAt: key.createdAt, rateLimitPerMinute: key.rateLimitPerMinute },
            },
          };
        }
        // a missing workspace is the legacy "Missing workspaceId in body"
        if (outcome.ok === false && /Workspace ID is required/i.test(outcome.message)) {
          return { status: 400, body: { status: 'error', message: 'Missing workspaceId in body' } };
        }
        return { status: outcome.status, body: { status: 'error', message: outcome.message, ...(outcome.ok === false && outcome.code ? { code: outcome.code } : {}) } };
      },
    });
  });

  app.delete("/api/v1/keys/revoke/:keyId", authenticate, async (req: express.Request, res: express.Response) => {
    const keyId = String((req.params as Record<string, string>).keyId || '');
    if (!keyId) return res.status(400).json({ status: "error", message: "Missing keyId in path" });
    // which command runs depends on the key: a workspace key is an owner's write in that workspace, a
    // key made before keys belonged to a workspace is its maker's own. The route reads that, then the
    // command checks the caller against it. Outside the key's workspace the answer is the same 404 as
    // a missing id, so the id cannot be probed across workspaces.
    const lookup = await revokeKeyLookup(getDb(), (req as AuthenticatedRequest).user, keyId);
    if (lookup.status === 404) return res.status(404).json({ status: "error", message: "API key not found." });
    const workspaceId = lookup.status === 'workspace' ? lookup.workspaceId : '';
    const definition = workspaceId ? apiKeyRevokeCommand : apiKeyRevokePersonalCommand;
    await executeCommand(req, res, {
      definition,
      workspaceId,
      input: workspaceId ? { workspaceId, keyId } : { keyId },
      formatResponse: (outcome) => {
        if (outcome.ok) return { status: 200, body: { status: "success", message: "API key revoked successfully." } };
        if (outcome.status === 404) return { status: 404, body: { status: "error", message: "API key not found." } };
        // the role refusal this address always gave (the command's own wording is the generic one)
        if (outcome.code === 'ROLE_REQUIRED') return { status: 403, body: { status: "error", message: "Only an owner revokes this workspace's API keys." } };
        return { status: outcome.status, body: { status: "error", message: outcome.message } };
      },
    });
  });

  // I-22: rename a workspace key in place; the key's workspace is read from the key, the command checks the caller
  app.patch("/api/v1/keys/:keyId", authenticate, async (req: express.Request, res: express.Response) => {
    const keyId = String((req.params as Record<string, string>).keyId || '');
    const lookup = await renameKeyLookup(getDb(), (req as AuthenticatedRequest).user, keyId);
    // K1 (OPEN-3121): outside the key's workspace the id is unknown — the same 404 as a missing id, never a
    // 403 that would confirm the key exists in some workspace
    if (lookup.status === 404) return res.status(404).json({ status: "error", message: "API key not found." });
    await executeCommand(req, res, {
      definition: apiKeyRenameCommand,
      workspaceId: lookup.workspaceId,
      input: { workspaceId: lookup.workspaceId, keyId, name: (req.body as { name?: unknown } | undefined)?.name },
      formatResponse: (outcome) => {
        if (outcome.ok) {
          const data = outcome.data as { keyId: string; name: string };
          return { status: 200, body: { status: "success", key: { id: data.keyId, name: data.name } } };
        }
        return { status: outcome.status, body: { status: "error", message: outcome.message, ...(outcome.code ? { code: outcome.code } : {}) } };
      },
    });
  });

  // --- User Custom Gemini AI Key Management ---
  app.post("/api/v1/user/ai-key", authenticate, async (req: express.Request, res: express.Response) => {
    await executeCommand(req, res, {
      definition: userAiKeySetCommand,
      workspaceId: '',
      input: req.body,
      formatResponse: (outcome) => {
        if (outcome.ok) {
          const data = outcome.data as { hasCustomApiKey: boolean; apiKeySuffix: string };
          return {
            status: 200,
            body: {
              status: "success",
              message: "Gemini API key encrypted and saved securely.",
              hasCustomApiKey: data.hasCustomApiKey,
              apiKeySuffix: data.apiKeySuffix,
            },
          };
        }
        if (outcome.status === 401) return { status: 401, body: { status: "error", message: "Unauthenticated: " + outcome.message } };
        return { status: 400, body: { status: "error", message: outcome.message } };
      },
    });
  });

  app.delete("/api/v1/user/ai-key", authenticate, async (req: express.Request, res: express.Response) => {
    await executeCommand(req, res, {
      definition: userAiKeyRemoveCommand,
      workspaceId: '',
      input: {},
      formatResponse: (outcome) => (outcome.ok
        ? { status: 200, body: { status: "success", message: "Custom Gemini API key removed.", hasCustomApiKey: false } }
        : { status: outcome.status, body: { status: "error", message: outcome.message } }),
    });
  });

  app.get("/api/v1/user/ai-key-status", authenticate, async (req: express.Request, res: express.Response) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const db = getDb();
      const userDoc = await db.collection("users").doc(authReq.user.uid).get();
      const data = userDoc.data();
      const hasCustomApiKey = Boolean(data?.geminiApiKeyEncrypted || data?.geminiApiKey);
      const apiKeySuffix = data?.apiKeySuffix || (data?.geminiApiKey ? data.geminiApiKey.slice(-4) : null);

      res.json({
        status: "success",
        hasCustomApiKey,
        apiKeySuffix
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // EVT-1 (#1073): masked outbound webhook subscriptions, recent delivery attempts, and outbox queue health.
  app.get("/api/v1/webhooks", authenticate, requireWorkspaceRole(['owner']), async (req: express.Request, res: express.Response) => {
    try {
      const workspaceId = String(req.query.workspaceId || '').trim();
      const subscriptionId = req.query.subscriptionId ? String(req.query.subscriptionId).trim() : undefined;
      const db = getDb();

      maybeScheduleOpportunisticOutboxSweep(db, { workspaceId });

      const [subscriptions, deliveries, pendingCountSnap, retryCountSnap, deadLetterCountSnap] = await Promise.all([
        listWebhookSubscriptions(db, workspaceId),
        listWebhookDeliveries(db, workspaceId, subscriptionId, 50),
        db.collection('outboxEvents').where('workspaceId', '==', workspaceId).where('status', '==', 'pending').count().get(),
        db.collection('outboxEvents').where('workspaceId', '==', workspaceId).where('status', '==', 'retry').count().get(),
        db.collection('outboxEvents').where('workspaceId', '==', workspaceId).where('status', '==', 'dead_letter').count().get(),
      ]);

      res.json({
        status: 'success',
        subscriptions,
        deliveries,
        outboxCounts: {
          pending: pendingCountSnap.data().count,
          retry: retryCountSnap.data().count,
          deadLetter: deadLetterCountSnap.data().count,
        },
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // INT-1 (#1073): redacted workspace integration connections, open quarantine queue, and canonical ID lookup.
  app.get("/api/v1/integrations", authenticate, requireWorkspaceRole(['owner', 'accountant']), async (req: express.Request, res: express.Response) => {
    try {
      const workspaceId = String(req.query.workspaceId || '').trim();
      const db = getDb();
      const [canBePaidOnline, connections, openExceptions, recentRuns] = await Promise.all([
        connectedPaymentAccount(db, workspaceId).then(Boolean),
        listIntegrationConnections(db, workspaceId),
        listSyncExceptions(db, workspaceId, { status: 'open' }),
        listIntegrationSyncRuns(db, workspaceId, 20),
      ]);

      const provider = req.query.provider ? String(req.query.provider).trim() as IntegrationProvider : undefined;
      const connectionId = req.query.connectionId ? String(req.query.connectionId).trim() as string : undefined;
      const entityType = req.query.entityType ? String(req.query.entityType).trim() as ExternalLinkEntityType : undefined;
      const externalId = req.query.externalId ? String(req.query.externalId).trim() : undefined;

      const resolvedLink = provider && connectionId && entityType && externalId
        ? await resolveInternalIdForExternalEntity(db, { workspaceId, provider, connectionId, entityType, externalId })
        : null;

      res.json({
        status: 'success',
        connections,
        // whether the platform can take payments at all (the Stripe key is set)
        paymentsReady: paymentsReady(),
        // and whether this workspace's customers can pay online now: the same check the pay link makes
        canBePaidOnline,
        openExceptions: openExceptions.slice(0, 100).map(redactSyncExceptionForClient),
        recentRuns,
        ...(resolvedLink ? { resolvedLink } : {}),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });
}
