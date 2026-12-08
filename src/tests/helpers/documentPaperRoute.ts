/**
 * The documents router on a random port with one workspace seeded, for the PDF-download tests.
 *
 * Its identity comes from the `x-test-uid` header (there is no Firebase token in a unit test), which is what
 * lets a screen's own download function be pointed at it. The server, the workspace row and the teardown live
 * here so each test only says what its own documents are.
 */
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Router } from 'express';
import crypto from 'crypto';

export interface DocumentRouteServer {
  server: Server;
  base: string;
  workspaceId: string;
  /** the one customer seeded for every test; a test that needs more makes its own */
  customerId: string;
  ownerUid: string;
  /** the connected database, so a test can seed more rows or check what it wrote */
  db: import('../../server/db/pgFirestore').Firestore;
  close: () => Promise<void>;
}

export interface DocumentRouteSeed {
  db: DocumentRouteServer['db'];
  workspaceId: string;
  customerId: string;
}

/**
 * Start the documents router and seed a workspace (plus one customer) for `owner-1`.
 *
 * The router is passed in rather than imported here, so each test still names the module it exercises
 * (`src/tests/helpers/authzInventory.ts` reads those names as test-discovery hints) while the server, the
 * seeded rows and the teardown stay in one place.
 *
 * @param router    the documents router under test (`documentRouter`)
 * @param workspace the workspace document's own fields; `name` is required
 * @param seed      extra rows to seed once the workspace exists (invoices, more customers)
 */
export async function startDocumentRouteServer(
  router: Router,
  workspace: { name: string } & Record<string, unknown>,
  seed?: (context: DocumentRouteSeed) => Promise<void>,
): Promise<DocumentRouteServer> {
  const express = (await import('express')).default;
  const { getDb } = await import('../../server/db/firestore');
  const db = getDb();
  const workspaceId = `ws_docs_${crypto.randomBytes(4).toString('hex')}`;
  const ownerUid = 'owner-1';
  const customerId = `${workspaceId}_cust`;
  await db.collection('workspaces').doc(workspaceId).set({ uid: ownerUid, members: [ownerUid], ...workspace });
  await db.collection('customers').doc(customerId).set({ workspaceId, name: 'Acme Trading' });
  if (seed) await seed({ db, workspaceId, customerId });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { user: { uid: string } }).user = { uid: String(req.header('x-test-uid')) };
    next();
  });
  app.use('/api/v1/documents', router);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    server,
    base,
    workspaceId,
    customerId,
    ownerUid,
    db,
    async close() {
      server.close();
      for (const table of ['invoices', 'customers', 'workspaces']) {
        await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [workspaceId]);
      }
      await db.terminate();
    },
  };
}
