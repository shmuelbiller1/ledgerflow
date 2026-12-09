import express from 'express';
import { getDb } from '../db/firestore';
import type { Firestore } from '../db/firestore';
import { SharedRateLimiter } from '../middleware/sharedRateLimiter';
import { findLiveVendorLink, VENDOR_LINK_TOKEN } from '../services/vendorPortalService';
import { receiveVendorUpload, VENDOR_UPLOAD_LIMITS, VendorUploadError } from '../services/vendorUploadService';

/**
 * G-17 (#1207) step 2: `POST /api/v1/public/vendor-upload/:token`, where a vendor sends a bill through the
 * link a workspace gave them (`docs/design/G-17-vendor-portal-upload.md` §2).
 *
 * No sign-in and no cookies (the `/api/v1/public/` prefix skips the CSRF check; there is nothing to forge).
 * Order: the token's shape (400 before any read), the per-IP limit, the link (unknown, expired, revoked and
 * dead-vendor links all get the same 404), the per-link limit, then the file. The body limit for this path is
 * 10 MB (`VENDOR_UPLOAD_JSON_ROUTE` in `http/securityMiddleware.ts`). It is registered before the API request
 * logger, and no answer or log line repeats the token.
 */
export const VENDOR_UPLOAD_PATH = '/api/v1/public/vendor-upload/:token';

const HOUR = 60 * 60 * 1000;
const NOT_FOUND = 'This upload link is not valid any more. Ask the business that sent it for a new one.';

export interface VendorUploadRouteOptions {
  db?: () => Firestore;
  now?: () => Date;
  limiters?: { perIp: SharedRateLimiter; perLink: SharedRateLimiter };
}

export function registerVendorUploadRoutes(app: express.Express, options: VendorUploadRouteOptions = {}): void {
  const dbOf = options.db ?? getDb;
  const now = options.now ?? (() => new Date());
  let limiters = options.limiters;
  const limits = () => (limiters ??= {
    perIp: new SharedRateLimiter({ keyPrefix: 'vendor-upload-ip', windowMs: HOUR, max: VENDOR_UPLOAD_LIMITS.perIpPerHour }, dbOf()),
    perLink: new SharedRateLimiter({ keyPrefix: 'vendor-upload-link', windowMs: HOUR, max: VENDOR_UPLOAD_LIMITS.perLinkPerHour }, dbOf()),
  });

  app.post(VENDOR_UPLOAD_PATH, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const token = String(req.params.token || '');
    if (!VENDOR_LINK_TOKEN.test(token)) {
      return res.status(400).json({ status: 'error', code: 'INVALID_LINK', message: 'This upload link is not complete. Copy the whole link and try again.' });
    }
    const tooMany = (reset: number) => {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((reset - Date.now()) / 1000))));
      return res.status(429).json({ status: 'error', code: 'RATE_LIMIT_EXCEEDED', message: 'Too many uploads. Try again later.' });
    };
    try {
      const db = dbOf();
      const byIp = await limits().perIp.checkAndIncrement(req.ip || 'unknown');
      if (!byIp.allowed) return tooMany(byIp.resetTime);
      const link = await findLiveVendorLink(db, token, now());
      if (!link) return res.status(404).json({ status: 'error', code: 'NOT_FOUND', message: NOT_FOUND });
      const byLink = await limits().perLink.checkAndIncrement(link.id, link.workspaceId);
      if (!byLink.allowed) return tooMany(byLink.resetTime);
      const receipt = await receiveVendorUpload(db, link, req.body, now());
      return res.status(receipt.duplicate ? 200 : 201).json({ received: true, reference: receipt.reference });
    } catch (err) {
      if (err instanceof VendorUploadError) {
        return res.status(err.status).json({ status: 'error', code: err.code, message: err.message });
      }
      // never the token, and never the error text (it could name tables or ids)
      console.error('[vendor-upload] failed', err instanceof Error ? err.name : typeof err);
      return res.status(500).json({ status: 'error', code: 'UPLOAD_FAILED', message: 'The file could not be received. Try again in a few minutes.' });
    }
  });
}
