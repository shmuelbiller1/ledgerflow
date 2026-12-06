import express from 'express';

/**
 * S-49: the bare Express app for the API server. `x-powered-by` is switched off for every route,
 * including the webhook and CSP-report handlers mounted before `applySecurityMiddleware`, so the
 * framework is never advertised. Kept here (not inline in `server.ts`) so the hardening line does
 * not grow the `server.ts` line count the quality ratchet tracks.
 */
export type ExpressApp = express.Express;

export function createExpressApp(): ExpressApp {
  const app = express();
  app.disable('x-powered-by');
  return app;
}
