import crypto from 'node:crypto';
import type { Firestore } from '../../../server/db/firestore';
import { isMailConfigured } from '../../../server/services/mailer';
import { EmailInboxError } from './emailInboxProvider';

/**
 * The receiving address itself (K-35): one live name per workspace, replaced names retired but
 * reserved to their owner, and turning delivery to a name on or off. Split out of the inbox service
 * so both files stay readable; the service re-exports what routes and tests already import.
 */

const ADDRESSES = 'workspaceEmailAddresses';
const ALIASES = 'workspaceEmailAliases';

// ------------------------------------------------------------------ configuration

export function inboundDomain(env: NodeJS.ProcessEnv = process.env): string {
  return (env.RESEND_INBOUND_DOMAIN ?? '').trim().toLowerCase().replace(/^@/, '');
}

export interface EmailInboxConfiguration {
  domain: boolean;
  webhookSecret: boolean;
  sending: boolean;
}

export function emailInboxConfiguration(): EmailInboxConfiguration {
  return {
    domain: Boolean(inboundDomain()),
    webhookSecret: Boolean(process.env.RESEND_INBOUND_WEBHOOK_SECRET?.trim()),
    sending: isMailConfigured(),
  };
}

export const emailInboxConfigured = (config: EmailInboxConfiguration = emailInboxConfiguration()) =>
  config.domain && config.webhookSecret && Boolean(process.env.RESEND_API_KEY?.trim());

// ------------------------------------------------------------------ records

export interface EmailAddressRecord {
  id: string;
  workspaceId: string;
  localPart: string;
  domain: string;
  enabled: boolean;
  createdByUid: string;
  createdAt: string;
  updatedAt: string;
}

// ------------------------------------------------------------------ the address

export function randomLocalPart(): string {
  return `bbg-${crypto.randomBytes(9).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

const LOCAL_PART = /^[a-z0-9][a-z0-9._-]{2,39}$/;

export function normalizeLocalPart(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!LOCAL_PART.test(value)) {
    throw new EmailInboxError(400, 'The address name needs 3–40 letters, numbers, dots, underscores or hyphens, and must start with a letter or number.', 'INVALID_LOCAL_PART');
  }
  return value;
}

export async function addressRecord(db: Firestore, workspaceId: string): Promise<EmailAddressRecord | null> {
  const row = (await db.collection(ADDRESSES).doc(workspaceId).get()).data() as EmailAddressRecord | undefined;
  return row && row.workspaceId === workspaceId ? row : null;
}

export async function emailAddressStatus(db: Firestore, workspaceId: string) {
  const record = await addressRecord(db, workspaceId);
  const domain = inboundDomain();
  return {
    configuration: emailInboxConfiguration(),
    address: record && domain ? `${record.localPart}@${domain}` : null,
    localPart: record?.localPart ?? null,
    enabled: Boolean(record?.enabled),
    domain: domain || null,
  };
}

/** The owner replaces the address (a fresh random name, or one they choose) and turns receiving back on. */
export interface EmailAliasRecord {
  id: string;
  workspaceId: string;
  domain: string;
  /** True only while this is the workspace's live receiving name; a replaced name stays reserved, inactive. */
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

const addressTaken = () => new EmailInboxError(409, 'Another business already uses that address name. Choose a different one.', 'ADDRESS_TAKEN');

/**
 * The owner replaces the address (a fresh random name, or one they choose) and turns receiving back on.
 * A replaced name is retired, never freed: it stays reserved to this workspace (inactive, so mail to it
 * is turned away) because senders go on using a published address long after it was replaced — freeing
 * it would let another business claim the name and receive that person's mail.
 */
export async function setEmailAddress(db: Firestore, input: { workspaceId: string; uid: string; localPart?: string }): Promise<EmailAddressRecord> {
  const domain = inboundDomain();
  if (!domain) throw new EmailInboxError(503, 'Email receiving is not set up on this server yet (its domain is missing).', 'INBOX_NOT_CONFIGURED');
  const localPart = input.localPart !== undefined ? normalizeLocalPart(input.localPart) : randomLocalPart();
  const clash = await db.collection(ADDRESSES).where('localPart', '==', localPart).limit(2).get();
  if (clash.docs.some(doc => String(doc.id) !== input.workspaceId)) throw addressTaken();
  const aliasClash = (await db.collection(ALIASES).doc(localPart).get()).data() as EmailAliasRecord | undefined;
  if (aliasClash && aliasClash.workspaceId !== input.workspaceId) throw addressTaken();
  const now = new Date().toISOString();
  const previous = await addressRecord(db, input.workspaceId);
  const record: EmailAddressRecord = {
    id: input.workspaceId,
    workspaceId: input.workspaceId,
    localPart,
    domain,
    enabled: true,
    createdByUid: previous?.createdByUid ?? input.uid,
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  };
  await db.runTransaction(async tx => {
    const aliasRef = db.collection(ALIASES).doc(localPart);
    const currentAlias = (await tx.get(aliasRef)).data() as EmailAliasRecord | undefined;
    if (currentAlias && currentAlias.workspaceId !== input.workspaceId) throw addressTaken();
    if (previous && previous.localPart !== localPart) {
      tx.set(db.collection(ALIASES).doc(previous.localPart), {
        id: previous.localPart, workspaceId: input.workspaceId, domain, active: false,
        createdAt: previous.createdAt, updatedAt: now,
      } satisfies EmailAliasRecord);
    }
    tx.set(aliasRef, {
      id: localPart, workspaceId: input.workspaceId, domain, active: true,
      createdAt: currentAlias?.createdAt ?? previous?.createdAt ?? now, updatedAt: now,
    } satisfies EmailAliasRecord);
    tx.set(db.collection(ADDRESSES).doc(input.workspaceId), record);
  });
  return record;
}

export async function setEmailAddressEnabled(db: Firestore, workspaceId: string, enabled: boolean): Promise<EmailAddressRecord> {
  const record = await addressRecord(db, workspaceId);
  if (!record) throw new EmailInboxError(404, 'This business has no email address yet.', 'ADDRESS_NOT_FOUND');
  const next = { ...record, enabled, updatedAt: new Date().toISOString() };
  await db.collection(ADDRESSES).doc(workspaceId).set(next);
  return next;
}

export async function resolveRecipientWorkspace(db: Firestore, recipient: string): Promise<{ workspaceId: string; record: EmailAddressRecord } | null> {
  const domain = inboundDomain();
  const at = recipient.lastIndexOf('@');
  if (!domain || at < 1) return null;
  const localPart = recipient.slice(0, at).trim().toLowerCase();
  const host = recipient.slice(at + 1).trim().toLowerCase();
  if (host !== domain) return null;
  const found = await db.collection(ADDRESSES).where('localPart', '==', localPart).limit(2).get();
  if (found.docs.length !== 1) return null;
  const record = found.docs[0].data() as EmailAddressRecord;
  if (!record.enabled || record.domain !== domain || record.localPart !== localPart) return null;
  return { workspaceId: record.workspaceId, record };
}
