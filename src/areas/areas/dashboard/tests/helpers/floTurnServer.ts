import express from 'express';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import type { Firestore } from '../../server/db/firestore';
import { createSandboxPersonRouter } from '../../server/routes/sandboxRoutes';
import type { TurnDependencies } from '../../server/services/assistantTurnHandler';

type Query = (sql: string, values?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number }>;

/**
 * The sandbox person router on a local port, with workspaces `w` (owner, viewer, member) and `o` (owner2, viewer)
 * and `query` standing in for Postgres. The signed-in person is the `x-test-uid` header; optional headers
 * `x-test-apikey`, `x-test-developer` and `x-test-agent` stand in for the other caller kinds. Returns the w base URL.
 */
export async function startFloTurnServer(t: TestContext, query: Query, modelClient: TurnDependencies['modelClient']): Promise<string> {
  const workspaces: Record<string, Record<string, unknown>> = {
    w: { uid: 'owner', members: ['owner', 'viewer', 'member'], roles: { viewer: 'viewer', member: 'viewer' }, currency: 'USD', bypassBilling: true },
    o: { uid: 'owner2', members: ['owner2', 'viewer'], roles: { viewer: 'viewer' }, currency: 'USD', bypassBilling: true },
  };
  const db = {
    tableSource: (table: string) => `"${table}"`,
    pool: { query, connect: async () => ({ query, release: () => {} }) },
    collection: (collection: string) => ({
      doc: (id: string) => ({
        get: async () => ({ exists: Boolean(workspaces[id]), data: () => collection === 'workspaces' ? workspaces[id] : undefined }),
        set: async () => {},
      }),
      where: () => ({ limit: () => ({ get: async () => ({ docs: [] }) }) }),
    }),
  } as unknown as Firestore;
  const app = express(); app.disable('x-powered-by'); app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/sandboxes', (req, _res, next) => {
    Object.assign(req, { user: {
      uid: req.header('x-test-uid'), aal: 'aal2',
      ...(req.header('x-test-apikey') ? { usedApiKeyId: req.header('x-test-apikey') } : {}),
      ...(req.header('x-test-developer') ? { developerWorkspaceId: req.header('x-test-developer') } : {}),
      ...(req.header('x-test-agent') ? { assistantSandboxId: req.header('x-test-agent') } : {}),
    } });
    next();
  }, createSandboxPersonRouter(db, { turnRateLimit: (_req, _res, next) => next(), modelClient }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/workspaces/w/sandboxes`;
}
