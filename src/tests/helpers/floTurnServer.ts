import express from 'express';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import type { Firestore } from '../../server/db/firestore';
import { createSandboxPersonRouter } from '../../server/routes/sandboxRoutes';
import type { TurnDependencies } from '../../server/services/assistantTurnHandler';

type Query = (sql: string, values?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number }>;

/**
 * The sandbox person router on a local port, with workspace `w` (owner + a viewer) and `query` standing
 * in for Postgres. The signed-in person is the `x-test-uid` header. Returns the sandboxes base URL.
 */
export async function startFloTurnServer(t: TestContext, query: Query, modelClient: TurnDependencies['modelClient']): Promise<string> {
  const workspace: Record<string, unknown> = { uid: 'owner', members: ['owner', 'viewer'], roles: { viewer: 'viewer' }, currency: 'USD', bypassBilling: true };
  const db = {
    tableSource: (table: string) => `"${table}"`,
    pool: { query, connect: async () => ({ query, release: () => {} }) },
    collection: (collection: string) => ({
      doc: (id: string) => ({
        get: async () => ({ exists: id === 'w', data: () => collection === 'workspaces' && id === 'w' ? workspace : undefined }),
        set: async () => {},
      }),
      where: () => ({ limit: () => ({ get: async () => ({ docs: [] }) }) }),
    }),
  } as unknown as Firestore;
  const app = express(); app.disable('x-powered-by'); app.use(express.json());
  app.use('/api/v1/workspaces/:workspaceId/sandboxes', (req, _res, next) => {
    Object.assign(req, { user: { uid: req.header('x-test-uid'), aal: 'aal2' } });
    next();
  }, createSandboxPersonRouter(db, { turnRateLimit: (_req, _res, next) => next(), modelClient }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/workspaces/w/sandboxes`;
}
