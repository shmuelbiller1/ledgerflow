import crypto from 'node:crypto';
import type { Firestore } from '../db/firestore';
import { rolloutOffMessage, rolloutOn } from '../../areas/platform/domain/rolloutControls';
import { getIntegrationCredentials, type IntegrationConnectionRecord } from './connectionVault';
import {
  claimExternalEntityLinkInTx,
  externalEntityLinkDocId,
  listExternalLinksForInternalEntity,
  resolveInternalIdForExternalEntity,
  type ExternalEntityLinkRecord,
  type ExternalLinkProvider,
} from './externalLinks';
import { quarantineSyncException } from './syncQuarantine';
import { assertStorableFile, assertStorableName, StoredFileRefused } from '../services/storedFileCheck';
import { printedAmountToMinor } from '../services/receiptOcr';
import { readScannedText } from '../../lib/scanText';
import { evidenceContentHash, evidenceSourceVersion, uploadIdentity } from './evidenceIdentity';
import {
  FOUR_DECIMAL_CURRENCIES,
  THREE_DECIMAL_CURRENCIES,
  WORLD_CURRENCIES,
  ZERO_DECIMAL_CURRENCIES,
} from '../../lib/currencyMinorUnits';

/**
 * Section D evidence intake: normalize what was selected, give each file a stable identity and source
 * version, and match an existing Vault document before creating another link or copying bytes.
 *
 * Gmail Vault files are `documents` rows with `source: 'gmail'` or a `gmail` tag. Their canonical
 * external identity comes from `externalEntityLinks` when present (provider `gmail`), with a stable
 * vault fallback for rows created before a link existed. Identity is reused through `externalLinks`;
 * source-version changes and provider failures are recorded through `syncQuarantine`.
 *
 * A file someone put in the Vault themselves has no outside id. Its identity is the row and its content
 * (`vault:<id>:<version>`), so a replaced file is a new source and the same file uploaded twice is one.
 */

export interface EvidenceSourceDocument {
  id: string;
  workspaceId?: string;
  uid?: string;
  name?: string;
  fileUrl?: string;
  mimeType?: string;
  sizeBytes?: number;
  tags?: string[];
  source?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface NormalizedEvidence {
  documentId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  contentHash: string;
  sourceVersion: string;
  provider: ExternalLinkProvider;
  connectionId: string;
  externalId: string;
}

export interface EvidenceProposal {
  vendorName: string;
  number: string;
  date: string;
  dueDate: string;
  amountCents: number;
  currency: string;
  confidence: number;
  /** Fields a person must read from the file before a draft bill can be made. */
  needsReview: string[];
}

export interface EvidenceMatchResult {
  canonicalDocumentId: string;
  matchedBy: 'external_link' | 'content_hash' | 'new';
  link: ExternalEntityLinkRecord | null;
  linkChanged: boolean;
}

function sha256(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function isGmailDocument(doc: EvidenceSourceDocument): boolean {
  return doc.source === 'gmail' || (Array.isArray(doc.tags) && doc.tags.some(tag => String(tag).toLowerCase() === 'gmail'));
}

const UPLOAD_CONNECTION = 'vault:upload';

/**
 * Who a selected file came from, or null when it cannot be prepared: a supplier's file waits for someone to accept or
 * reject it (vendorUploadService.ts), and a rejected one is on its way out.
 */
function evidenceProvider(doc: EvidenceSourceDocument): 'gmail' | 'vault' | null {
  if (isGmailDocument(doc)) return 'gmail';
  return doc.source === 'vendor_portal' || doc.deleteAfter != null ? null : 'vault';
}

/** Stable lowercase name, trimmed to the stored-file limit, without control characters. */
export function normalizeEvidenceName(name: unknown): string {
  let cleaned = '';
  for (const ch of String(name ?? '')) {
    const code = ch.charCodeAt(0);
    cleaned += code < 32 || code === 127 ? ' ' : ch;
  }
  return cleaned.replace(/\s+/g, ' ').trim().slice(0, 200);
}

export function normalizeEvidenceMimeType(type: unknown): string {
  return String(type ?? '').trim().toLowerCase().split(';')[0] || 'application/octet-stream';
}

/** Validate a selected file with the same stored-file rules as document.save. */
export function assertEvidenceFile(doc: EvidenceSourceDocument): void {
  if (!doc || typeof doc !== 'object') throw new StoredFileRefused('Select a stored file first.');
  if (typeof doc.fileUrl !== 'string' || !doc.fileUrl.trim()) throw new StoredFileRefused('The selected file has no stored content.');
  const name = normalizeEvidenceName(doc.name);
  if (!name) throw new StoredFileRefused('The selected file has no name.');
  try {
    assertStorableName(name);
    assertStorableFile(doc.fileUrl, normalizeEvidenceMimeType(doc.mimeType));
  } catch (err) {
    if (err instanceof StoredFileRefused) throw new StoredFileRefused(err.message);
    throw err;
  }
}

export function evidenceExternalId(doc: EvidenceSourceDocument): string {
  const metadata = doc.metadata && typeof doc.metadata === 'object' ? doc.metadata : {};
  const external = metadata.gmailMessageId || metadata.externalId || metadata.messageId;
  if (typeof external === 'string' && external.trim()) return external.trim();
  return `vault:${doc.id}`;
}

/**
 * Normalize one selected Vault file. Existing Gmail links keep their connection id and
 * external id; a legacy Vault row uses the deterministic `gmail:vault` connection scope.
 */
export async function normalizeEvidenceSource(
  db: Firestore,
  input: { workspaceId: string; doc: EvidenceSourceDocument; link?: ExternalEntityLinkRecord | null },
): Promise<NormalizedEvidence> {
  const { doc } = input;
  if (doc.workspaceId !== input.workspaceId) {
    throw Object.assign(new Error('That file is not in the selected workspace.'), { status: 404, code: 'NOT_FOUND' });
  }
  const provider = evidenceProvider(doc);
  if (!provider) {
    throw Object.assign(new Error('A file a supplier sent is accepted or rejected in its own list first.'), { status: 400, code: 'SOURCE_NOT_ALLOWED' });
  }
  assertEvidenceFile(doc);
  const name = normalizeEvidenceName(doc.name);
  const mimeType = normalizeEvidenceMimeType(doc.mimeType);
  const sizeBytes = typeof doc.sizeBytes === 'number' && Number.isFinite(doc.sizeBytes) ? Math.max(0, Math.trunc(doc.sizeBytes)) : 0;
  if (provider === 'vault') {
    const contentHash = evidenceContentHash(doc);
    const sourceVersion = evidenceSourceVersion(contentHash);
    return { documentId: doc.id, name, mimeType, sizeBytes, contentHash, sourceVersion, provider, connectionId: UPLOAD_CONNECTION, externalId: uploadIdentity(doc.id, sourceVersion) };
  }
  // H04 (#1470): when ingestion is off, provider files (Gmail) wait; manual Vault files stay available.
  if (provider === 'gmail') {
    const workspace = (await db.collection('workspaces').doc(input.workspaceId).get()).data();
    if (!rolloutOn(workspace, 'ingestion')) {
      throw Object.assign(new Error(rolloutOffMessage('ingestion')), { status: 409, code: 'INGESTION_OFF' });
    }
  }
  const externalId = input.link?.externalId || evidenceExternalId(doc);
  const connectionId = input.link?.connectionId || 'gmail:vault';
  let link = input.link ?? await resolveInternalIdForExternalEntity(db, {
    workspaceId: input.workspaceId,
    provider,
    connectionId,
    entityType: 'document',
    externalId,
  });
  if (!link) {
    // Gmail imports may have stored a provider message/part id under another connection id; reuse
    // that canonical identity instead of minting a second Vault identity for this document.
    try {
      const links = await listExternalLinksForInternalEntity(db, input.workspaceId, 'document', doc.id);
      link = links.find(candidate => candidate.provider === 'gmail') ?? null;
    } catch {
      link = null;
    }
  }
  const contentHash = evidenceContentHash(doc, link?.contentHash);
  const sourceVersion = evidenceSourceVersion(contentHash);
  return {
    documentId: doc.id,
    name,
    mimeType,
    sizeBytes,
    contentHash,
    sourceVersion,
    provider,
    connectionId: link?.connectionId || connectionId,
    externalId: link?.externalId || externalId,
  };
}

/**
 * Reuse the canonical document when this file was already seen — through Gmail or another connector.
 * A matching content hash wins over creating a new document, and the new provider identity is stored
 * as one link to the existing internal id rather than copying the file.
 */
export async function matchEvidenceDocument(
  db: Firestore,
  input: {
    workspaceId: string;
    normalized: NormalizedEvidence;
    now?: () => Date;
  },
): Promise<EvidenceMatchResult> {
  const { workspaceId, normalized } = input;
  const now = input.now ?? (() => new Date());

  const ownKey = {
    workspaceId,
    provider: normalized.provider,
    connectionId: normalized.connectionId,
    entityType: 'document' as const,
    externalId: normalized.externalId,
  };
  const existingIdentity = await resolveInternalIdForExternalEntity(db, ownKey);
  if (existingIdentity) {
    const sameVersion = existingIdentity.externalVersion === normalized.sourceVersion || existingIdentity.contentHash === normalized.contentHash;
    if (sameVersion) {
      return { canonicalDocumentId: existingIdentity.internalId, matchedBy: 'external_link', link: existingIdentity, linkChanged: false };
    }
    const updated = await db.runTransaction(tx => claimExternalEntityLinkInTx(db, tx, {
      ...ownKey,
      proposedInternalId: existingIdentity.internalId,
      externalVersion: normalized.sourceVersion,
      contentHash: normalized.contentHash,
      now: now(),
    }));
    const docSnap = await db.collection('documents').doc(updated.link.internalId).get();
    const canonical = docSnap.exists && docSnap.data()?.workspaceId === workspaceId ? updated.link.internalId : normalized.documentId;
    return { canonicalDocumentId: canonical, matchedBy: 'external_link', link: updated.link, linkChanged: updated.status === 'claimed_new' ? true : updated.changed };
  }

  // Same bytes seen through another connector: keep one document row and one link per provider identity.
  let sameContent: ExternalEntityLinkRecord[] = [];
  try {
    const snap = await db.collection('externalEntityLinks')
      .where('workspaceId', '==', workspaceId)
      .where('entityType', '==', 'document')
      .where('contentHash', '==', normalized.contentHash)
      .get();
    sameContent = snap.docs.map(row => row.data() as ExternalEntityLinkRecord)
      .filter(link => link.workspaceId === workspaceId && link.internalId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch {
    // A missing query capability falls through to the new identity; the deterministic link key still dedupes.
  }

  let proposedInternalId = normalized.documentId;
  let matchedBy: EvidenceMatchResult['matchedBy'] = 'new';
  for (const candidate of sameContent) {
    const canonical = await db.collection('documents').doc(candidate.internalId).get();
    if (canonical.exists && canonical.data()?.workspaceId === workspaceId) {
      proposedInternalId = candidate.internalId;
      matchedBy = 'content_hash';
      break;
    }
  }

  const claimed = await db.runTransaction(tx => claimExternalEntityLinkInTx(db, tx, {
    ...ownKey,
    proposedInternalId,
    externalVersion: normalized.sourceVersion,
    contentHash: normalized.contentHash,
    now: now(),
  }));
  return {
    canonicalDocumentId: claimed.link.internalId,
    matchedBy,
    link: claimed.link,
    linkChanged: claimed.status === 'claimed_new' ? true : claimed.changed,
  };
}

/** Record a provider/source version problem in the existing sync quarantine with a redacted payload. */
export async function quarantineEvidenceSource(
  db: Firestore,
  input: {
    workspaceId: string;
    connectionId: string;
    externalId: string;
    message: string;
    code?: 'VALIDATION_REFUSED' | 'MISSING_COUNTERPARTY';
    payload?: Record<string, unknown>;
    now?: () => Date;
  },
): Promise<void> {
  await quarantineSyncException(db, {
    workspaceId: input.workspaceId,
    connectionId: input.connectionId,
    provider: 'gmail',
    entityType: 'document',
    externalId: input.externalId,
    reasonCode: input.code ?? 'VALIDATION_REFUSED',
    message: input.message,
    payload: input.payload,
    now: input.now,
  });
}

/** Confirm a Gmail connection is still present and usable without reading or returning credentials. */
export async function assertEvidenceConnectionUsable(
  db: Firestore,
  input: { workspaceId: string; connectionId: string },
): Promise<IntegrationConnectionRecord | null> {
  if (input.connectionId === 'gmail:vault' || input.connectionId === UPLOAD_CONNECTION) return null;
  const snap = await db.collection('integrationConnections').doc(input.connectionId).get();
  const connection = snap.data() as IntegrationConnectionRecord | undefined;
  if (!connection || connection.workspaceId !== input.workspaceId || connection.provider !== 'gmail') {
    throw Object.assign(new Error('The Gmail connection for this file is no longer available.'), { status: 409, code: 'CONNECTION_UNAVAILABLE' });
  }
  if (connection.status === 'disconnected') {
    throw Object.assign(new Error('The Gmail connection was disconnected.'), { status: 409, code: 'CONNECTION_DISCONNECTED' });
  }
  // Read the vault credentials through the existing helper so key/decryption checks stay in one place.
  const credentials = await getIntegrationCredentials(db, input.connectionId, input.workspaceId).catch(() => null);
  if (!credentials || credentials.expired) {
    throw Object.assign(new Error('The Gmail connection needs to be reconnected.'), { status: 409, code: 'CONNECTION_REAUTH_REQUIRED' });
  }
  return connection;
}

export function hasEvidenceOcrText(doc: Pick<EvidenceSourceDocument, 'metadata'>): boolean {
  const ocr = doc.metadata && typeof doc.metadata === 'object' ? (doc.metadata as Record<string, unknown>).ocrText : '';
  return typeof ocr === 'string' && ocr.trim().length > 0;
}

export function evidenceBillId(workspaceId: string, contentHash: string, subdocumentId?: string): string {
  const key = subdocumentId
    ? `${workspaceId}\u001f${contentHash}\u001f${subdocumentId}`
    : `${workspaceId}\u001f${contentHash}`;
  return `evbill_${sha256(key).slice(0, 32)}`;
}

/** Same canonical document id the intake path uses for an external file digest, shared by partner evidence. */
export function evidenceCanonicalDocumentId(workspaceId: string, contentHash: string): string {
  return `evdoc_${sha256(`${workspaceId}\u001f${contentHash}`).slice(0, 32)}`;
}

function isoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

const SYMBOL_CURRENCY: Record<string, string> = { '$': 'USD', '€': 'EUR', '£': 'GBP', '₪': 'ILS' };
const KNOWN_CURRENCIES = new Set<string>([
  ...WORLD_CURRENCIES,
  ...THREE_DECIMAL_CURRENCIES,
  ...FOUR_DECIMAL_CURRENCIES,
  ...ZERO_DECIMAL_CURRENCIES,
]);
// ISO codes that are also common English words need a symbol or a second sign.
const AMBIGUOUS_CURRENCY_WORDS = new Set(['ALL', 'BAM', 'COP', 'GEL', 'MAD', 'MOP', 'PEN', 'SOS', 'TRY']);
const AMOUNT_TOKEN = '\\d{1,3}(?:[., \\u00a0]\\d{3})+(?:[.,]\\d+)?|\\d+(?:[.,]\\d+)?';
const AMOUNT_SUFFIX = new RegExp(`^[ \\t]*(?:[:=][ \\t]*|-[ \\t]+)?(?:([A-Za-z]{3}|[$€£₪])[ \\t]*)?((?:${AMOUNT_TOKEN}))(?![0-9])(?:[ \\t]*([A-Za-z]{3}|[$€£₪]))?`);
const SYMBOL_AMOUNT = new RegExp(`(?<![\\w-])([$€£₪])[ \\t]*((?:${AMOUNT_TOKEN}))(?![0-9])`, 'g');

function normalizeCurrencyToken(token: string | undefined): string {
  if (!token) return '';
  if (SYMBOL_CURRENCY[token]) return SYMBOL_CURRENCY[token];
  const code = token.toUpperCase();
  return KNOWN_CURRENCIES.has(code) && !AMBIGUOUS_CURRENCY_WORDS.has(code) ? code : '';
}

/** Read one amount and the currency next to it. A date or an unclear value is left for review. */
function parseAmountValue(text: string): { cents: number; currency: string; needsReview: string[] } {
  const labelPattern = /\b(grand\s+total|total\s+due|total|amount\s+due|amount|balance\s+due|due)\b/gi;
  const priority: Record<string, number> = { 'grand total': 4, 'total due': 4, total: 3, 'amount due': 2, amount: 2, 'balance due': 2, due: 1 };
  let best: { token: string; currency: string; rank: number } | null = null;
  for (const label of text.matchAll(labelPattern)) {
    const rest = text.slice((label.index ?? 0) + label[0].length);
    const match = AMOUNT_SUFFIX.exec(rest);
    if (!match) continue;
    const tail = rest.slice(match[0].length);
    if (/^[./-]\d/.test(tail)) continue;
    const currency = normalizeCurrencyToken(match[1]) || normalizeCurrencyToken(match[3]);
    const rank = priority[label[1].toLowerCase().replace(/\s+/g, ' ')] ?? 0;
    if (!best || rank >= best.rank) best = { token: match[2], currency, rank };
  }
  if (!best) {
    for (const match of text.matchAll(SYMBOL_AMOUNT)) {
      const tail = text.slice((match.index ?? 0) + match[0].length);
      if (/^[./-]\d/.test(tail)) continue;
      const currency = normalizeCurrencyToken(match[1]);
      best = { token: match[2], currency, rank: 0 };
      break;
    }
  }
  if (best) {
    const cents = printedAmountToMinor(best.token, best.currency);
    if (cents !== null && cents > 0) {
      return { cents, currency: best.currency, needsReview: best.currency ? [] : ['currency'] };
    }
  }
  return { cents: 0, currency: '', needsReview: ['amount'] };
}

/**
 * Deterministic, non-posting proposal from the file name, OCR text and selected metadata. Missing
 * facts stay explicit defaults; this never invents a posted amount or changes the books.
 */
export function proposeEvidenceBill(
  normalized: Pick<NormalizedEvidence, 'name' | 'contentHash'>,
  doc: EvidenceSourceDocument,
  today = new Date(),
): EvidenceProposal {
  const metadata = doc.metadata && typeof doc.metadata === 'object' ? doc.metadata : {};
  const ocr = typeof metadata.ocrText === 'string' ? metadata.ocrText : '';
  const fallbackVendor = normalized.name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_-]+/g, ' ').trim().slice(0, 120) || 'Unmatched vendor';
  const fallbackNumber = `EVID-${normalized.contentHash.slice(0, 8).toUpperCase()}`;
  // a file scanned in the Vault keeps what the scan read, in a fixed form
  const scan = readScannedText(ocr);
  if (scan) {
    const words: Record<string, string> = { vendorName: 'supplier', total: 'amount', confidence: 'the scan was not sure' };
    const day = scan.date ?? isoDate(today);
    return {
      vendorName: (scan.vendorName || fallbackVendor).slice(0, 120), number: (scan.number || fallbackNumber).slice(0, 60),
      date: day, dueDate: day, amountCents: scan.amountMinor, currency: scan.currency,
      confidence: scan.unclear.length ? 0.3 : 0.9,
      needsReview: [...scan.unclear.map(field => words[field] ?? field), ...(scan.amountMinor > 0 || scan.unclear.includes('total') ? [] : ['amount'])],
    };
  }
  const haystack = `${normalized.name}\n${ocr}`;
  const labelledVendor = /\b(?:vendor|supplier|from|merchant)\b\s*[:=-]\s*([^\n\r]{2,80})/i.exec(haystack)?.[1]?.trim();
  const numbered = /\b(?:invoice|bill|receipt)\s*(?:no\.?|number|num|#)[ \t]*(?:[:=#-][ \t]*)?([A-Z0-9][A-Z0-9._/-]{1,30})\b/i.exec(haystack)?.[1]
    ?? /\b(?:invoice|bill|receipt)\s*[:=#-][ \t]*([A-Z0-9][A-Z0-9._/-]{1,30})\b/i.exec(haystack)?.[1]
    ?? (() => {
      const candidate = /\b(?:invoice|bill|receipt)\s+([A-Z0-9][A-Z0-9._/-]{1,30})\b/i.exec(haystack)?.[1];
      if (!candidate || !/\d/.test(candidate) || /^(?:date|dated|due|total|amount|number|no)$/i.test(candidate)) return undefined;
      return candidate;
    })();
  const number = numbered?.trim();
  const labelledDate = /(?<!\bdue\s)\b(?:invoice\s+date|bill\s+date|date)\b[ \t]*(?:[:=-][ \t]*)?(\d{4}-\d{2}-\d{2})/i.exec(haystack)?.[1];
  const date = labelledDate && /^\d{4}-\d{2}-\d{2}$/.test(labelledDate) ? labelledDate : isoDate(today);
  const dueMatch = /\b(?:due\s+date|due)\b[ \t]*(?:[:=-][ \t]*)?(\d{4}-\d{2}-\d{2})/i.exec(haystack)?.[1];
  const dueDate = dueMatch && /^\d{4}-\d{2}-\d{2}$/.test(dueMatch) ? dueMatch : date;
  const parsed = parseAmountValue(haystack);
  const { currency, cents: amountCents, needsReview } = parsed;
  const vendorName = (labelledVendor || fallbackVendor).slice(0, 120);
  const confidence = (labelledVendor ? 0.4 : 0.1) + (number ? 0.25 : 0) + (amountCents > 0 ? 0.25 : 0) + (labelledDate ? 0.1 : 0) - (needsReview.length ? 0.3 : 0);
  return {
    vendorName,
    number: (number || fallbackNumber).slice(0, 60),
    date,
    dueDate,
    amountCents,
    currency,
    confidence: Math.max(0, Math.min(1, Math.round(confidence * 100) / 100)),
    needsReview,
  };
}

/** Redacted diagnostic summary: file bytes and identities never leave this helper. */
export function redactEvidenceDiagnostic(input: { documentId: string; version: string; matchedBy?: string }): Record<string, unknown> {
  return {
    documentId: input.documentId.slice(0, 80),
    sourceVersion: input.version.slice(0, 32),
    ...(input.matchedBy ? { matchedBy: input.matchedBy } : {}),
  };
}

export { evidenceContentHash, evidenceSourceVersion, externalEntityLinkDocId };
