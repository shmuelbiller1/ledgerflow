import crypto from 'crypto';
import type { Firestore } from '../db/firestore';
import { booksAtRest } from '../../lib/scheduledWork';

/**
 * G-17 (#1207) vendor portal links: a vendor sends bills through a private link the workspace gave them
 * (`docs/design/G-17-vendor-portal-upload.md`). This file holds the link's token rules and the lookup that
 * the public upload route uses; the commands that make and revoke links are in `commands/vendorPortal.ts`.
 *
 * - The token is `vup_` + 32 random bytes (base64url, 43 characters). Only its SHA-256 is stored; the full
 *   link is shown once, when it is made, and a lost link is replaced, never recovered.
 * - Workspace and vendor come from the link record, never from a request.
 * - Unknown, expired and revoked links answer the same way (`null`), so a guesser learns nothing.
 * - The token never goes into logs, errors or audit lines: only the link id and `hashPrefix`
 *   (the first 6 characters of the hash).
 */
export const VENDOR_LINK_TOKEN = /^vup_[A-Za-z0-9_-]{43}$/;
export const VENDOR_LINK_DAYS = { min: 7, max: 365, default: 90 } as const;
export const VENDOR_LINKS = 'vendorPortalLinks';
export const VENDOR_UPLOADS = 'vendorUploads';

export interface VendorPortalLink {
  id: string;
  workspaceId: string;
  vendorId: string;
  tokenHash: string;
  hashPrefix: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  revokedBy: string | null;
}

export const hashVendorToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

/** A new token and the record to store for it (the token itself is not in the record). */
export function mintVendorLink(input: { workspaceId: string; vendorId: string; createdBy: string; days: number; now: Date }): { token: string; link: VendorPortalLink } {
  const token = `vup_${crypto.randomBytes(32).toString('base64url')}`;
  const tokenHash = hashVendorToken(token);
  const expires = new Date(input.now.getTime() + input.days * 86_400_000);
  return {
    token,
    link: {
      id: `vpl_${crypto.randomBytes(12).toString('hex')}`,
      workspaceId: input.workspaceId,
      vendorId: input.vendorId,
      tokenHash,
      hashPrefix: tokenHash.slice(0, 6),
      createdBy: input.createdBy,
      createdAt: input.now.toISOString(),
      expiresAt: expires.toISOString(),
      revokedAt: null,
      revokedBy: null,
    },
  };
}

/** Whether a stored link can still be used at `now`. */
export const isLiveVendorLink = (link: Partial<VendorPortalLink> | undefined, now: Date): link is VendorPortalLink =>
  !!link && !link.revokedAt && typeof link.expiresAt === 'string' && Date.parse(link.expiresAt) > now.getTime()
  && typeof link.workspaceId === 'string' && link.workspaceId !== '' && typeof link.vendorId === 'string' && link.vendorId !== '';

/**
 * The live link for a token, or null for a malformed, unknown, expired or revoked one (the caller answers
 * all of them with the same 404). One indexed read by hash; the token is checked for shape first.
 */
export async function findLiveVendorLink(db: Firestore, token: string, now: Date): Promise<VendorPortalLink | null> {
  if (!VENDOR_LINK_TOKEN.test(token)) return null;
  const found = await db.collection(VENDOR_LINKS).where('tokenHash', '==', hashVendorToken(token)).limit(1).get();
  const doc = found.docs[0];
  if (!doc) return null;
  const link = { ...(doc.data() as Partial<VendorPortalLink>), id: doc.id };
  if (!isLiveVendorLink(link, now)) return null;
  // the vendor must still be there, in the same workspace, and not blocked: a merged or deleted vendor's
  // record is gone (contactMergeService deletes it), so its old links stop working (audit of #1279)
  const vendor = (await db.collection('vendors').doc(link.vendorId).get()).data();
  if (!vendor || vendor.workspaceId !== link.workspaceId || vendor.status === 'blocked') return null;
  // inactive workspaces (frozen, pending deletion, moved, or gone) accept no outside vendor uploads
  const workspace = (await db.collection('workspaces').doc(link.workspaceId).get()).data();
  if (!workspace || booksAtRest(workspace)) return null;
  return link;
}
