/**
 * G-17 (#1207) step 1: make and revoke a vendor's bill-upload link (`docs/design/G-17-vendor-portal-upload.md` §1).
 *
 * Owners and accountants only, signed in as a person (`peopleOnly`: an API key cannot open a way into the
 * workspace's inbox). The token is minted in the handler, only its hash is stored, and the token itself is
 * handed back from `afterCommit`, so it is shown once and is never part of the recorded result a retry
 * replays. Audit lines carry the link id and the first 6 characters of the hash, never the token.
 */
import { z } from 'zod';
import type { AnyCommandDefinition, CommandDefinition } from './types';
import { VENDOR_LINKS, VENDOR_LINK_DAYS, mintVendorLink, type VendorPortalLink } from '../services/vendorPortalService';

const notFound = (what: string) => Object.assign(new Error(`${what} is not in this workspace.`), { status: 404, code: 'NOT_FOUND' });

type LinkSummary = Omit<VendorPortalLink, 'tokenHash'>;
const summary = ({ tokenHash: _hash, ...rest }: VendorPortalLink): LinkSummary => rest;

export const vendorPortalLinkCreateInput = z.object({
  workspaceId: z.string().min(1).max(200).optional(),
  vendorId: z.string().min(1).max(200),
  /** how long the link works, in days (7 to 365; 90 unless chosen) */
  days: z.number().int().min(VENDOR_LINK_DAYS.min).max(VENDOR_LINK_DAYS.max).optional(),
}).strict();

export const vendorPortalLinkCreateCommand: CommandDefinition<typeof vendorPortalLinkCreateInput, { link: LinkSummary }> = {
  name: 'vendor.portallinkcreate', apiKeyScope: 'write:workspaces',
  input: vendorPortalLinkCreateInput,
  roles: ['owner', 'accountant'],
  peopleOnly: true,
  async prepare(ctx, input) {
    const vendor = (await ctx.db.collection('vendors').doc(input.vendorId).get()).data();
    if (!vendor || vendor.workspaceId !== ctx.workspaceId) throw notFound('That vendor');
  },
  async handler(ctx, tx, input) {
    // re-read inside the transaction: the vendor may have been removed since `prepare`
    const vendor = (await tx.get(ctx.db.collection('vendors').doc(input.vendorId))).data();
    if (!vendor || vendor.workspaceId !== ctx.workspaceId) throw notFound('That vendor');
    const { token, link } = mintVendorLink({
      workspaceId: ctx.workspaceId, vendorId: input.vendorId, createdBy: ctx.actor,
      days: input.days ?? VENDOR_LINK_DAYS.default, now: new Date(),
    });
    tx.set(ctx.db.collection(VENDOR_LINKS).doc(link.id), link);
    // shown once; not in the recorded result (see the header)
    ctx.afterCommit(() => ({ token }));
    return { link: summary(link) };
  },
  async preview(_ctx, input) {
    return {
      title: `Make a bill upload link for vendor ${input.vendorId}`,
      lines: [
        'The vendor can send bills (PDF or photo) to your inbox without signing in',
        'Nothing they send is posted: you accept each one as a draft bill, or reject it',
        `The link works for ${input.days ?? VENDOR_LINK_DAYS.default} days and is shown once`,
      ],
    };
  },
  audit(_input, result) {
    return {
      action: 'VENDOR_PORTAL_LINK_CREATED',
      entityType: 'vendors',
      entityId: result.link.vendorId,
      description: `Made bill upload link ${result.link.id} for vendor ${result.link.vendorId}`,
      details: { linkId: result.link.id, hashPrefix: result.link.hashPrefix, expiresAt: result.link.expiresAt },
    };
  },
  inverse(_input, result) { return { command: 'vendor.portallinkrevoke', input: { linkId: result.link.id } }; },
  risk: 'normal',
  describe: {
    sentence: 'Make the private link a vendor uses to send bills to the inbox; give it only to that vendor. It never posts anything: staff accept or reject each upload.',
    example: { vendorId: 'ven_1', days: 90 },
    refusals: [
      { code: 'NOT_FOUND', when: 'The vendor is not in this workspace.', next: 'Reload the vendor list.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner or an accountant.', next: 'Ask an owner or an accountant.' },
      { code: 'INVALID_INPUT', when: 'The number of days is not between 7 and 365.', next: 'Choose 7 to 365 days.' },
    ],
  },
};

export const vendorPortalLinkRevokeInput = z.object({
  workspaceId: z.string().min(1).max(200).optional(),
  linkId: z.string().min(1).max(200),
}).strict();

export const vendorPortalLinkRevokeCommand: CommandDefinition<typeof vendorPortalLinkRevokeInput, { link: LinkSummary; changed: boolean }> = {
  name: 'vendor.portallinkrevoke', apiKeyScope: 'write:workspaces',
  input: vendorPortalLinkRevokeInput,
  roles: ['owner', 'accountant'],
  peopleOnly: true,
  async prepare(ctx, input) {
    const link = (await ctx.db.collection(VENDOR_LINKS).doc(input.linkId).get()).data();
    if (!link || link.workspaceId !== ctx.workspaceId) throw notFound('That link');
  },
  async handler(ctx, tx, input) {
    const ref = ctx.db.collection(VENDOR_LINKS).doc(input.linkId);
    const link = (await tx.get(ref)).data() as VendorPortalLink | undefined;
    if (!link || link.workspaceId !== ctx.workspaceId) throw notFound('That link');
    if (link.revokedAt) return { link: summary({ ...link, id: input.linkId }), changed: false };
    const revoked = { ...link, id: input.linkId, revokedAt: new Date().toISOString(), revokedBy: ctx.actor };
    tx.update(ref, { revokedAt: revoked.revokedAt, revokedBy: revoked.revokedBy });
    return { link: summary(revoked), changed: true };
  },
  async preview(_ctx, input) {
    return { title: `Turn off bill upload link ${input.linkId}`, lines: ['The link stops working at once', 'Uploads already in the inbox stay there'] };
  },
  audit(_input, result) {
    if (!result.changed) return null;
    return {
      action: 'VENDOR_PORTAL_LINK_REVOKED',
      entityType: 'vendors',
      entityId: result.link.vendorId,
      description: `Turned off bill upload link ${result.link.id} for vendor ${result.link.vendorId}`,
      details: { linkId: result.link.id, hashPrefix: result.link.hashPrefix },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Turn off a vendor\'s bill upload link so it stops working; uploads already received stay in the inbox. Make a new link to replace it.',
    example: { linkId: 'vpl_0123456789abcdef01234567' },
    refusals: [
      { code: 'NOT_FOUND', when: 'The link is not in this workspace.', next: 'Reload the vendor\'s links.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner or an accountant.', next: 'Ask an owner or an accountant.' },
    ],
  },
};

export const VENDOR_PORTAL_COMMANDS: AnyCommandDefinition[] = [vendorPortalLinkCreateCommand, vendorPortalLinkRevokeCommand];
