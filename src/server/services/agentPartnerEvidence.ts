/**
 * Section E (#1470 D02): partner evidence validation, canonical document identity and submission.
 * The identity is shared with the in-app intake path, so one file has one canonical document id
 * and can hold more than one bill subdocument.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import type { Firestore, Transaction } from '../db/firestore';
import { claimExternalEntityLinkInTx, externalEntityLinkDocId, type ExternalEntityLinkRecord } from '../integrations/externalLinks';
import { evidenceCanonicalDocumentId } from '../integrations/evidenceIntake';
import { evidenceSourceVersion } from '../integrations/evidenceIdentity';
import {
  AGENT_EVIDENCE_COLLECTION, AgentGrantRefused, assertAgentGrantUsable, requireAgentOperation, type AgentGrantContext,
} from '../auth/agentGrant';
import { LEDGER_WRITER_ROLES } from '../middleware/requireLedgerWriter';
import {
  PARTNER_API_BASE, PARTNER_EVIDENCE_RETENTION_DAYS, PARTNER_SOURCE_PATTERN, type PartnerEvidenceInput,
} from '../../lib/agentPartnerContract';

export interface AgentEvidenceRecord {
  id: string;
  workspaceId: string;
  grantId: string;
  clientId: string;
  source: string;
  sourceRef: { externalId: string; version?: string; contentHash?: string; subdocumentId?: string };
  vendorName: string;
  invoiceNumber?: string;
  date: string;
  dueDate?: string;
  amountCents: number;
  currency: string;
  memo?: string;
  idempotencyKey: string;
  requestHash: string;
  contentHash: string;
  /** Content digest shared with the in-app intake identity (file digest when the partner sent one). */
  documentContentHash?: string;
  /** Stable source version, computed by the same helper as evidence intake. */
  sourceVersion?: string;
  /** Canonical document identity: one document can hold several bill subdocuments. */
  canonicalDocumentId?: string;
  /** Deterministic external link id for this partner source identity. */
  externalLinkId?: string;
  canonicalSourceId: string;
  duplicateStatus: 'new' | 'duplicate';
  duplicateOfId?: string | null;
  accountId?: string;
  status: 'submitted' | 'proposed' | 'needs_review';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  retainUntil: string;
  proposal?: {
    proposalId: string; sandboxId: string; stepId: string; reviewUrl: string; createdAt: string;
    /** the account the app asked for; absent on proposals from before 25 Dec 2026 */
    accountId?: string;
  } | null;
  proposalClaim?: { id: string; at: string } | null;
}

const idempotencyKeySchema = z.string().trim().min(8).max(120).regex(/^[A-Za-z0-9._:-]+$/, 'Use letters, digits and . _ : -');

export function parseIdempotencyKey(value: unknown): string {
  const parsed = idempotencyKeySchema.safeParse(value);
  if (!parsed.success) {
    throw new AgentGrantRefused('Send Idempotency-Key with 8 to 120 letters, digits or . _ : -', 400, 'INVALID_INPUT', parsed.error.issues);
  }
  return parsed.data;
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine(value => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, 'Use a real calendar date');

export const partnerEvidenceSchema = z.object({
  source: z.string().regex(PARTNER_SOURCE_PATTERN),
  sourceRef: z.object({
    externalId: z.string().trim().min(1).max(200),
    version: z.string().trim().min(1).max(80).optional(),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/, 'Use a lowercase SHA-256 hex digest').optional(),
    subdocumentId: z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9._:-]+$/, 'Use letters, digits and . _ : -').optional(),
  }).strict(),
  vendorName: z.string().trim().min(1).max(120),
  invoiceNumber: z.string().trim().min(1).max(80).optional(),
  date: isoDate,
  dueDate: isoDate.optional(),
  amountCents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  currency: z.string().regex(/^[A-Z]{3}$/, 'Use a three-letter ISO currency code'),
  memo: z.string().trim().max(500).optional(),
  accountId: z.string().trim().min(1).max(200).optional(),
}).strict();

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const input = value as Record<string, unknown>;
    return `{${Object.keys(input).sort((a, b) => a.localeCompare(b)).filter(key => input[key] !== undefined).map(key => `${JSON.stringify(key)}:${canonicalJson(input[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

export function requirePartnerWriter(context: AgentGrantContext, roleMessage: string): void {
  if (!LEDGER_WRITER_ROLES.includes(context.role)) {
    throw new AgentGrantRefused(roleMessage, 403, 'ROLE_REQUIRED');
  }
  if (context.workspace.requireTwoStep === true) {
    throw new AgentGrantRefused('This workspace requires fresh two-step sign-in for drafts; a partner cannot provide it', 403, 'TWO_STEP_REQUIRED');
  }
}

/** Resolve and claim the canonical document identity for one partner evidence record inside its transaction. */
async function canonicalPartnerDocument(
  db: Firestore,
  tx: Transaction,
  input: {
    workspaceId: string; clientId: string; source: string;
    sourceRef: { externalId: string; version?: string; contentHash?: string; subdocumentId?: string };
    documentContentHash: string; sourceVersion: string; at: string;
  },
): Promise<{ canonicalDocumentId: string; externalLinkId: string }> {
  const snap = await tx.get(db.collection('externalEntityLinks')
    .where('workspaceId', '==', input.workspaceId)
    .where('entityType', '==', 'document')
    .where('contentHash', '==', input.documentContentHash));
  const sameContent = snap.docs.map(doc => doc.data() as ExternalEntityLinkRecord)
    .filter(link => link.workspaceId === input.workspaceId && link.internalId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  let canonicalDocumentId: string | undefined;
  for (const candidate of sameContent) {
    if (candidate.internalId.startsWith('evdoc_')) { canonicalDocumentId = candidate.internalId; break; }
    const doc = await tx.get(db.collection('documents').doc(candidate.internalId));
    if (doc.exists && doc.data()?.workspaceId === input.workspaceId) { canonicalDocumentId = candidate.internalId; break; }
  }
  const proposedInternalId = canonicalDocumentId ?? evidenceCanonicalDocumentId(input.workspaceId, input.documentContentHash);
  const externalKey = {
    workspaceId: input.workspaceId, provider: 'partner' as const, connectionId: `agent:${input.clientId}`,
    entityType: 'document' as const,
    externalId: `${input.source}:${input.sourceRef.externalId}${input.sourceRef.subdocumentId ? `#${input.sourceRef.subdocumentId}` : ''}`,
  };
  const claimed = await claimExternalEntityLinkInTx(db, tx, {
    ...externalKey, proposedInternalId, externalVersion: input.sourceVersion,
    contentHash: input.documentContentHash, now: new Date(input.at),
  });
  return {
    canonicalDocumentId: claimed.link.internalId,
    externalLinkId: externalEntityLinkDocId(externalKey),
  };
}

/** A second submission for the same file or source id must not silently drop corrected figures. A note is not a figure. */
function figuresDifferFrom(existing: AgentEvidenceRecord, input: PartnerEvidenceInput): boolean {
  return existing.vendorName !== input.vendorName
    || (existing.invoiceNumber ?? '') !== (input.invoiceNumber ?? '')
    || existing.date !== input.date
    || (existing.dueDate ?? '') !== (input.dueDate ?? '')
    || existing.amountCents !== input.amountCents
    || existing.currency !== input.currency;
}

export async function submitPartnerEvidence(
  db: Firestore,
  context: AgentGrantContext,
  rawInput: unknown,
  idempotencyKeyHeader: unknown,
  now = Date.now(),
): Promise<{ evidence: AgentEvidenceRecord; created: boolean; duplicateStatus: 'new' | 'duplicate'; statusUrl: string }> {
  requireAgentOperation(context, 'evidence.submit');
  requirePartnerWriter(context, 'This person’s role cannot submit evidence for this grant');
  const parsed = partnerEvidenceSchema.safeParse(rawInput);
  if (!parsed.success) throw new AgentGrantRefused('Invalid evidence input', 400, 'INVALID_INPUT', parsed.error.issues);
  const input: PartnerEvidenceInput = parsed.data;
  if (!context.sources.includes(input.source)) {
    throw new AgentGrantRefused('This source is not allowed by the grant', 403, 'FORBIDDEN', { allowedSources: context.sources });
  }
  const idempotencyKey = parseIdempotencyKey(idempotencyKeyHeader);
  const requestHash = sha256(canonicalJson(input));
  const contentHash = sha256(canonicalJson({
    source: input.source, externalId: input.sourceRef.externalId, version: input.sourceRef.version ?? null,
    sourceContentHash: input.sourceRef.contentHash ?? null, vendorName: input.vendorName, invoiceNumber: input.invoiceNumber ?? null,
    date: input.date, dueDate: input.dueDate ?? null, amountCents: input.amountCents, currency: input.currency,
    ...(input.sourceRef.subdocumentId ? { subdocumentId: input.sourceRef.subdocumentId } : {}),
  }));
  // One document identity shared with the in-app intake path: the file digest when the partner sent
  // one, otherwise the canonical payload digest. A subdocument keeps its own bill source id.
  const documentContentHash = input.sourceRef.contentHash ?? contentHash;
  const sourceVersion = evidenceSourceVersion(documentContentHash);
  const subdocument = input.sourceRef.subdocumentId;
  const canonicalSourceId = `${context.grant.clientId}:${input.source}:${input.sourceRef.externalId}:${input.sourceRef.version ?? 'v1'}${subdocument ? `:${subdocument}` : ''}`;
  const recordId = `ev_${sha256(`${context.workspaceId}\u001f${context.grant.id}\u001f${idempotencyKey}`).slice(0, 40)}`;
  const at = new Date(now).toISOString();
  const retainUntil = new Date(now + PARTNER_EVIDENCE_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const collection = db.collection(AGENT_EVIDENCE_COLLECTION);

  // Claim the idempotency key and run duplicate detection in one serializable transaction, so two
  // concurrent deliveries cannot both create evidence or bypass the canonical-source scan.
  const result = await db.runTransaction(async tx => {
    const existingByKey = (await tx.get(collection.doc(recordId))).data() as AgentEvidenceRecord | undefined;
    if (existingByKey) {
      if (existingByKey.requestHash !== requestHash) {
        throw new AgentGrantRefused('That Idempotency-Key was already used with different evidence', 409, 'IDEMPOTENCY_CONFLICT');
      }
      return { evidence: existingByKey, created: false, duplicateStatus: existingByKey.duplicateStatus };
    }

    // Duplicate detection across deliveries and grants in this workspace: one canonical evidence record
    // for the same partner source+version or the same content digest. Never a second bill.
    const all = await tx.get(collection.where('workspaceId', '==', context.workspaceId));
    const records = all.docs.map(doc => doc.data() as AgentEvidenceRecord);
    const duplicate = records.find(record => record.id !== recordId && (
      record.canonicalSourceId === canonicalSourceId
      || ((record.sourceRef?.subdocumentId ?? undefined) === subdocument
        && (record.documentContentHash ?? record.contentHash) === documentContentHash)));
    if (duplicate) {
      if ((duplicate.canonicalSourceId === canonicalSourceId && duplicate.contentHash !== contentHash)
        || figuresDifferFrom(duplicate, input)) {
        throw new AgentGrantRefused('This file or source id was already submitted with different figures', 409, 'EVIDENCE_CONFLICT',
          // another connection's record is not this app's to know
          duplicate.grantId === context.grant.id ? { existingEvidenceId: duplicate.id, statusUrl: `${PARTNER_API_BASE}/status/${duplicate.id}` } : undefined);
      }
      if (duplicate.grantId !== context.grant.id) {
        // Another connected app submitted the same document: keep workspace-level deduplication but
        // give this grant its own usable evidence record with the same canonical identity.
        const identity = await canonicalPartnerDocument(db, tx, {
          workspaceId: context.workspaceId, clientId: context.grant.clientId, source: input.source,
          sourceRef: input.sourceRef, documentContentHash, sourceVersion, at,
        });
        const owned: AgentEvidenceRecord = {
          id: recordId, workspaceId: context.workspaceId, grantId: context.grant.id, clientId: context.grant.clientId,
          source: input.source, sourceRef: input.sourceRef, vendorName: input.vendorName,
          ...(input.invoiceNumber ? { invoiceNumber: input.invoiceNumber } : {}),
          date: input.date, ...(input.dueDate ? { dueDate: input.dueDate } : {}),
          amountCents: input.amountCents, currency: input.currency, ...(input.memo ? { memo: input.memo } : {}),
          idempotencyKey, requestHash, contentHash, documentContentHash, sourceVersion,
          canonicalDocumentId: identity.canonicalDocumentId, externalLinkId: identity.externalLinkId,
          canonicalSourceId, duplicateStatus: 'duplicate', duplicateOfId: duplicate.id,
          status: 'submitted', createdBy: context.personId, createdAt: at, updatedAt: at, retainUntil, proposal: null,
          ...(input.accountId ? { accountId: input.accountId } : {}),
        };
        tx.set(collection.doc(recordId), owned);
        return { evidence: owned, created: false, duplicateStatus: 'duplicate' as const };
      }
      const evidence: AgentEvidenceRecord = {
        ...duplicate, duplicateStatus: 'duplicate', duplicateOfId: duplicate.id,
      };
      return { evidence, created: false, duplicateStatus: 'duplicate' as const };
    }

    const identity = await canonicalPartnerDocument(db, tx, {
      workspaceId: context.workspaceId, clientId: context.grant.clientId, source: input.source,
      sourceRef: input.sourceRef, documentContentHash, sourceVersion, at,
    });
    const evidence: AgentEvidenceRecord = {
      id: recordId, workspaceId: context.workspaceId, grantId: context.grant.id, clientId: context.grant.clientId,
      source: input.source, sourceRef: input.sourceRef, vendorName: input.vendorName,
      ...(input.invoiceNumber ? { invoiceNumber: input.invoiceNumber } : {}),
      date: input.date, ...(input.dueDate ? { dueDate: input.dueDate } : {}),
      amountCents: input.amountCents, currency: input.currency, ...(input.memo ? { memo: input.memo } : {}),
      idempotencyKey, requestHash, contentHash, documentContentHash, sourceVersion,
      canonicalDocumentId: identity.canonicalDocumentId, externalLinkId: identity.externalLinkId,
      canonicalSourceId, duplicateStatus: 'new', duplicateOfId: null,
      status: 'submitted', createdBy: context.personId, createdAt: at, updatedAt: at, retainUntil, proposal: null,
      ...(input.accountId ? { accountId: input.accountId } : {}),
    };
    tx.set(collection.doc(recordId), evidence);
    return { evidence, created: true, duplicateStatus: 'new' as const };
  });
  await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  return { ...result, statusUrl: `${PARTNER_API_BASE}/status/${result.evidence.id}` };
}
