import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Router } from 'express';

/**
 * A real Express app for route tests against the test database: JSON body, the caller taken from `x-test-uid`
 * (the auth middleware is not under test here), the router mounted at `path`. Returns the server and its base URL.
 */
export async function startRouteServer(path: string, router: Router): Promise<{ server: Server; base: string }> {
  const express = (await import('express')).default;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: String(req.header('x-test-uid')) }; next(); });
  app.use(path, router);
  const server = app.listen(0);
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
