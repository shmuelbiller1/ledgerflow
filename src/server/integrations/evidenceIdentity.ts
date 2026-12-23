import crypto from 'node:crypto';

/** Which content a stored file has now. Kept apart from the intake itself, so the ledger's own checks can use it. */
function sha256(value: Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * Hash the stored content, not the row id or a URL's text, so the same bytes through another
 * connector match. A data address carries the bytes. An https address uses the trusted digest from
 * its server-written external link; without that digest the file is refused for review.
 */
export function evidenceContentHash(doc: { fileUrl?: unknown }, trustedContentHash?: string | null): string {
  const fileUrl = String(doc.fileUrl ?? '');
  const data = /^data:[^,;]+(?:;[^,;]+)*;base64,([\s\S]*)$/i.exec(fileUrl);
  if (data) {
    const bytes = Buffer.from(data[1].replace(/\s+/g, ''), 'base64');
    return sha256(bytes);
  }
  const trusted = typeof trustedContentHash === 'string' && /^[a-f0-9]{64}$/i.test(trustedContentHash)
    ? trustedContentHash.toLowerCase()
    : null;
  if (trusted) return trusted;
  throw Object.assign(new Error('This file has no trusted content digest; review it before intake.'), { status: 422, code: 'SOURCE_VERSION_UNVERIFIED' });
}

export function evidenceSourceVersion(contentHash: string): string {
  return contentHash.slice(0, 16);
}

/** How intake remembers a file someone put in the Vault: the row and its content, so a replaced file is a new source. */
export function uploadIdentity(documentId: string, sourceVersion: string): string {
  return `vault:${documentId}:${sourceVersion}`;
}
