/**
 * Pure rules for the email inbox (K-35): header ids, threading, sender authentication and attachment policy.
 *
 * Thread resolution follows rule 1 of GentleMail's `apps/mail/src/lib/threads.ts` (MIT, Copyright (c) 2026
 * Softwaiz; see `src/areas/email/THIRD_PARTY_NOTICES.md`): a message belongs to the conversation of a stored
 * Message-ID named by its In-Reply-To or References, inside the same mailbox — here, the same workspace.
 * GentleMail's subject-matching fallback is deliberately NOT used: LedgerFlow never joins mail by subject
 * alone, because two unrelated senders reuse subjects like "Invoice" every day.
 */

/** One normalized Message-ID, without the angle brackets mailers wrap it in. */
export function normalizeMessageId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/^</, '').replace(/>$/, '').trim();
  // A header value can carry comments or a display form; the id itself never contains spaces or controls.
  const first = trimmed.split(/[\s<>()[\]{};]/)[0] ?? '';
  const hasControl = [...first].some(ch => { const code = ch.charCodeAt(0); return code <= 0x1f || code === 0x7f; });
  return first.length <= 254 && !hasControl ? first : '';
}

/** The References header as a list of normalized ids, oldest first, capped like GentleMail's resolver. */
export function parseReferences(raw: unknown): string[] {
  const parts = Array.isArray(raw) ? raw.flatMap(value => String(value).split(/\s+/)) : String(raw ?? '').split(/\s+/);
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const part of parts) {
    const id = normalizeMessageId(part);
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
    if (ids.length >= 80) break;
  }
  return ids;
}

/**
 * Candidate ancestor ids, nearest first: In-Reply-To, then References from the newest backwards (the
 * direct parent is last in References). Matching is the caller's job, inside one workspace only.
 */
export function ancestorIdsOf(inReplyTo: unknown, references: unknown): string[] {
  const own = normalizeMessageId(inReplyTo);
  const refs = parseReferences(references);
  const ordered = [...(own ? [own] : []), ...refs.slice().reverse()];
  return [...new Set(ordered)];
}

/** Reply subject: keep one `Re:` prefix, never stack it (`Re: Re: Re:`). */
export function replySubjectOf(subject: string): string {
  const base = (subject || '').trim() || '(no subject)';
  return /^re\s*:/i.test(base) ? base : `Re: ${base}`;
}

export type AuthCheckResult = 'pass' | 'fail' | 'neutral' | 'softfail' | 'none' | 'temperror' | 'permerror' | 'unknown';

export interface SenderAuthResults {
  spf: AuthCheckResult;
  dkim: AuthCheckResult;
  dmarc: AuthCheckResult;
}

const AUTH_VALUES = new Set(['pass', 'fail', 'neutral', 'softfail', 'none', 'temperror', 'permerror']);

/** Reads SPF/DKIM/DMARC verdicts out of an Authentication-Results header, when the provider kept it. */
export function parseAuthResults(header: unknown): SenderAuthResults {
  const results: SenderAuthResults = { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' };
  if (typeof header !== 'string' || !header.trim()) return results;
  for (const key of ['spf', 'dkim', 'dmarc'] as const) {
    const found = new RegExp(`\\b${key}\\s*=\\s*([a-z]+)`, 'i').exec(header);
    const value = found?.[1]?.toLowerCase() ?? '';
    if (AUTH_VALUES.has(value)) results[key] = value as AuthCheckResult;
  }
  return results;
}

export type AuthWarning = 'sender_unverified' | 'sender_auth_failed' | 'unverified_joined_conversation';

/**
 * Resend's own verdicts (`authentication` on the received-email object): 'pass' | 'fail' | 'gray' |
 * 'processing_failed' | 'unknown', computed by the receiving server — the message itself cannot forge
 * them, unlike an Authentication-Results header it carries. `gray` means "not pass, not fail" (no SPF
 * record / unsigned or misaligned DKIM / no DMARC policy), so it reads as `neutral` here.
 */
export function authFromResend(authentication: unknown): SenderAuthResults {
  const results: SenderAuthResults = { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' };
  if (!authentication || typeof authentication !== 'object') return results;
  const source = authentication as Record<string, unknown>;
  for (const key of ['spf', 'dkim', 'dmarc'] as const) {
    const value = typeof source[key] === 'string' ? source[key].toLowerCase() : '';
    results[key] = value === 'pass' ? 'pass'
      : value === 'fail' ? 'fail'
      : value === 'gray' ? 'neutral'
      : value === 'processing_failed' ? 'temperror'
      : 'unknown';
  }
  return results;
}

/** True when the provider's own verdict is present at all (older stored mail has none). */
export function hasProviderAuth(authentication: unknown): boolean {
  return Boolean(authentication && typeof authentication === 'object');
}

/**
 * Anything but a clear pass on all three is "not verified" and warns — a missing answer included.
 * A hard failure anywhere gets the stronger warning. Finding nothing is not proof either way:
 * the screen shows the three results plainly and never calls a sender safe.
 */
export function authWarningsOf(auth: SenderAuthResults): AuthWarning[] {
  const values = [auth.spf, auth.dkim, auth.dmarc];
  if (values.every(value => value === 'pass')) return [];
  if (values.some(value => ['fail', 'softfail', 'temperror', 'permerror'].includes(value))) return ['sender_auth_failed'];
  return ['sender_unverified'];
}

/** Names and addresses a workspace knows as its own: the business itself, its people, its suppliers. */
export interface KnownIdentityClaims {
  names: string[];
  addresses: string[];
}

/** How a claimed name is compared: lower-case, punctuation away, single spaces ("Acme Ltd." is "acme ltd"). */
export function normalizeIdentityName(raw: unknown): string {
  return typeof raw === 'string'
    ? raw.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ')
    : '';
}

// Public mailbox domains prove nothing about who is behind an address, so a shared freemail domain
// alone never makes a sender an impostor — a claimed name still can.
const FREEMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'yahoo.com', 'icloud.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'mail.com',
]);

/**
 * True when the mail says it is from the business, one of its people or a known supplier — the display
 * name is one of theirs, or the address sits on one of their domains — while the sender checks did not
 * pass. A clear pass is proof enough to never call it pretending, and mail really from a known address
 * is wear and tear (a failed check), not pretending. The screen says plainly: "This says it is from
 * you, but it is not."
 */
export function claimsKnownIdentity(input: {
  fromName: string;
  fromAddress: string;
  auth: SenderAuthResults;
  known: KnownIdentityClaims;
}): boolean {
  if ([input.auth.spf, input.auth.dkim, input.auth.dmarc].every(value => value === 'pass')) return false;
  const address = input.fromAddress.trim().toLowerCase();
  const knownAddresses = input.known.addresses.map(value => value.trim().toLowerCase()).filter(Boolean);
  if (address && knownAddresses.includes(address)) return false;
  const claimedName = normalizeIdentityName(input.fromName);
  if (claimedName && input.known.names.some(name => normalizeIdentityName(name) === claimedName)) return true;
  const domain = address.includes('@') ? address.slice(address.lastIndexOf('@') + 1) : '';
  if (domain && !FREEMAIL_DOMAINS.has(domain)) {
    return knownAddresses.some(known => known.includes('@') && known.slice(known.lastIndexOf('@') + 1) === domain);
  }
  return false;
}

/**
 * What an email that talks about new bank details is worth: a warning on screen, never an action.
 * The inbox code that reads this has no path to bank details at all — the flag only ever explains itself.
 * The words are checked in English, Hebrew and Spanish, after invisible letters are taken out, and the
 * number shapes (IBAN, SWIFT/BIC, US routing) are validated properly so ordinary order numbers and
 * dates do not cry wolf. Finding nothing is not proof the email is harmless — the screen never says so.
 */
const BANK_WORDS_EN = /\b(bank account|bank details|new account|account number|routing number|sort code|iban|swift code|bic code|wire transfer|bank transfer|change[sd]? (of )?(bank|payment)|updated payment details|new payment details|pay (us )?(into|to) (this|the new)|our bank|new bank)\b/i;
// Hebrew phrases as escapes, like the detector patterns in floQuality/cleaner.ts: matching words are
// not display text, and the Hebrew-in-code ratchet counts display strings, not patterns.
const BANK_WORDS_HE = /(\u05d7\u05e9\u05d1\u05d5\u05df \u05d1\u05e0\u05e7|\u05e4\u05e8\u05d8\u05d9 \u05d1\u05e0\u05e7|\u05de\u05e1\u05e4\u05e8 \u05d7\u05e9\u05d1\u05d5\u05df|\u05d7\u05e9\u05d1\u05d5\u05df \u05d7\u05d3\u05e9|\u05d4\u05d1\u05e0\u05e7 \u05e9\u05dc\u05e0\u05d5|\u05d1\u05e0\u05e7 \u05d7\u05d3\u05e9|\u05e4\u05e8\u05d8\u05d9 \u05ea\u05e9\u05dc\u05d5\u05dd \u05d7\u05d3\u05e9\u05d9\u05dd|\u05e9\u05d9\u05e0\u05d5\u05d9 \u05e4\u05e8\u05d8\u05d9 \u05d4\u05ea\u05e9\u05dc\u05d5\u05dd|\u05d4\u05e2\u05d1\u05e8\u05d4 \u05d1\u05e0\u05e7\u05d0\u05d9\u05ea)/;
const BANK_WORDS_ES = /\b(cuenta bancaria|datos bancarios|n[úu]mero de cuenta|cuenta nueva|transferencia bancaria|cambiamos de banco|nuevas? coordenadas bancarias|nueva cuenta|nuestro banco)\b/i;

/** Letters a sender can hide words behind (zero-width, directional marks, soft hyphens) — removed before matching. */
function stripHiddenLetters(text: string): string {
  return text.replace(/[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, '');
}

function ibanIsReal(compact: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(compact)) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const code = ch >= '0' && ch <= '9' ? ch.charCodeAt(0) - 48 : ch.charCodeAt(0) - 55;
    remainder = (remainder * (code < 10 ? 10 : 100) + code) % 97;
  }
  return remainder === 1;
}

const BIC_COUNTRIES = new Set([
  'IL', 'US', 'GB', 'DE', 'FR', 'ES', 'CH', 'NL', 'IT', 'BE', 'AT', 'SE', 'DK', 'NO', 'FI', 'PT', 'IE',
  'CA', 'AU', 'NZ', 'JP', 'SG', 'HK', 'PL', 'CZ', 'HU', 'GR', 'TR', 'ZA', 'AE', 'SA', 'QA', 'IN', 'KR', 'BR', 'MX',
]);

/** An 8- or 11-character SWIFT/BIC whose country letters are a real country — words alone are too loose. */
function hasBic(text: string): boolean {
  for (const match of text.matchAll(/\b[A-Z]{4}([A-Z]{2})[A-Z0-9]{2}(?:[A-Z0-9]{3})?\b/g)) {
    if (BIC_COUNTRIES.has(match[1])) return true;
  }
  return false;
}

/** A US ABA routing number: nine digits, a Federal Reserve prefix, and the 3-7-1 checksum. */
function hasRoutingNumber(text: string): boolean {
  for (const match of text.matchAll(/\b\d{9}\b/g)) {
    const prefix = Number(match[0].slice(0, 2));
    const prefixOk = prefix <= 12 || (prefix >= 21 && prefix <= 32) || (prefix >= 61 && prefix <= 72) || prefix === 80;
    if (!prefixOk) continue;
    const digits = match[0].split('').map(Number);
    const checksum = 3 * digits[0] + 7 * digits[1] + digits[2] + 3 * digits[3] + 7 * digits[4] + digits[5] + 3 * digits[6] + 7 * digits[7] + digits[8];
    if (checksum % 10 === 0) return true;
  }
  return false;
}

export function mentionsBankDetails(text: string): boolean {
  const visible = stripHiddenLetters(text);
  if (BANK_WORDS_EN.test(visible) || BANK_WORDS_HE.test(visible) || BANK_WORDS_ES.test(visible)) return true;
  const upper = visible.toUpperCase();
  if (hasBic(upper) || hasRoutingNumber(upper)) return true;
  for (const match of upper.matchAll(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,6}(?: ?[A-Z0-9]{1,3})?\b/g)) {
    if (ibanIsReal(match[0].replace(/ /g, ''))) return true;
  }
  return false;
}

export type AttachmentRefusal =
  | 'too_many_files'
  | 'too_large'
  | 'html_or_svg_never_kept'
  | 'type_not_kept'
  | 'refused_by_storage_check'
  | 'download_failed'
  | 'storage_full'
  | 'no_longer_available';

/** Kept the way Gmail receipts are kept (`gmailComposioService.ts`), narrowed to PDFs and pictures (K-35). */
export const KEPT_ATTACHMENT_TYPES: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

/** The largest file kept: `document.save` takes up to 8,000,000 characters of data URI (base64 adds a third). */
export const MAX_ATTACHMENT_BYTES = 5_900_000;
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;

const NEVER_KEPT_TYPES = new Set([
  'text/html', 'application/xhtml+xml', 'image/svg+xml', 'text/javascript',
  'application/javascript', 'application/x-javascript', 'text/x-html',
]);

export function attachmentMimeType(declared: unknown, filename: string): string {
  const fromDeclared = typeof declared === 'string' ? declared.split(';')[0].trim().toLowerCase() : '';
  if (fromDeclared) return fromDeclared === 'image/jpg' ? 'image/jpeg' : fromDeclared;
  const ext = filename.split('.').pop()?.trim().toLowerCase() ?? '';
  return KEPT_ATTACHMENT_TYPES[ext] ?? (ext === 'svg' ? 'image/svg+xml' : ext === 'html' || ext === 'htm' ? 'text/html' : '');
}

export interface AttachmentDecision {
  keep: boolean;
  mimeType: string;
  refusal?: AttachmentRefusal;
}

/**
 * The file's real type, read from its first bytes — never from its name or the type the sender declared.
 * Only the kept/document types are recognised; anything else (HTML, SVG, executables, noise) returns null
 * and is refused by the caller with the reason that fits what was declared.
 */
export function sniffAttachmentMime(bytes: Uint8Array): string | null {
  const startsWith = (signature: number[], offset = 0) =>
    bytes.length >= offset + signature.length && signature.every((byte, i) => bytes[offset + i] === byte);
  if (startsWith([0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf'; // %PDF-
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith([0x47, 0x49, 0x46, 0x38])) return 'image/gif'; // GIF8
  if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp'; // RIFF....WEBP
  return null;
}

export interface BytesDecision {
  keep: boolean;
  mimeType: string;
  refusal?: AttachmentRefusal;
}

/**
 * The decision once the bytes are in hand: the sniffed type is the file's type, whatever the name or the
 * declared type claimed. A file whose bytes are no kept type is refused — with the HTML/SVG reason when
 * that is what was declared, so the reader sees the rule that bit.
 */
export function decideAttachmentBytes(input: {
  sniffedMimeType: string | null;
  actualBytes: number;
  declaredMimeType: string;
}): BytesDecision {
  if (input.actualBytes > MAX_ATTACHMENT_BYTES) {
    return { keep: false, mimeType: input.sniffedMimeType || input.declaredMimeType, refusal: 'too_large' };
  }
  if (!input.sniffedMimeType) {
    return {
      keep: false,
      mimeType: input.declaredMimeType,
      refusal: NEVER_KEPT_TYPES.has(input.declaredMimeType) ? 'html_or_svg_never_kept' : 'type_not_kept',
    };
  }
  return { keep: true, mimeType: input.sniffedMimeType };
}

/** Refuses with a reason a person can read in the UI; `index` is the file's place in the message. */
export function decideAttachment(input: { filename: string; declaredType?: unknown; sizeBytes?: number; index: number }): AttachmentDecision {
  const mimeType = attachmentMimeType(input.declaredType, input.filename);
  if (input.index >= MAX_ATTACHMENTS_PER_MESSAGE) return { keep: false, mimeType, refusal: 'too_many_files' };
  if (NEVER_KEPT_TYPES.has(mimeType)) return { keep: false, mimeType, refusal: 'html_or_svg_never_kept' };
  if (typeof input.sizeBytes === 'number' && input.sizeBytes > MAX_ATTACHMENT_BYTES) {
    return { keep: false, mimeType, refusal: 'too_large' };
  }
  if (!Object.values(KEPT_ATTACHMENT_TYPES).includes(mimeType)) return { keep: false, mimeType, refusal: 'type_not_kept' };
  return { keep: true, mimeType };
}
