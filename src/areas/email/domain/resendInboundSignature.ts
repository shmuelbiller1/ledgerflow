import crypto from 'node:crypto';

/**
 * Resend signs inbound ("email received") webhooks with Svix: the signed text is
 * `<svix-id>.<svix-timestamp>.<raw body>` and the secret is `whsec_` plus base64. Verified over the exact
 * raw bytes with a five-minute tolerance — the same posture as `inboundWebhookGateway.ts`, whose claim-once
 * lease the inbox service mirrors for the message itself.
 */
export const RESEND_INBOUND_TOLERANCE_SECONDS = 300;

/** Trailing base64 padding, removed by hand: a pattern over a stranger-length secret is a
 *  super-linear backtracking risk (Sonar) for no benefit — the scan here is one pass. */
function stripTrailingPadding(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 61) end -= 1; // '='
  return end === value.length ? value : value.slice(0, end);
}

/** Unpadded base64 body characters only, checked one pass at a time (same reason as above). */
function isBase64Body(value: string): boolean {
  if (value.length === 0) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    const ok = (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 43 || code === 47;
    if (!ok) return false;
  }
  return true;
}

function svixKey(secret: string): Buffer | null {
  const trimmed = secret.trim();
  const body = stripTrailingPadding(trimmed.startsWith('whsec_') ? trimmed.slice('whsec_'.length) : trimmed);
  if (!isBase64Body(body)) return null;
  const decoded = Buffer.from(body, 'base64');
  return decoded.length > 0 && stripTrailingPadding(decoded.toString('base64')) === body ? decoded : null;
}

export interface SvixVerificationInput {
  secret: string;
  svixId: string | undefined;
  timestampHeader: string | undefined;
  signatureHeader: string | undefined;
  rawBody: Buffer;
  /** The caller's clock, in seconds (the domain stays pure: it never reads the wall clock itself). */
  nowSeconds: number;
  toleranceSeconds?: number;
}

export function verifySvixSignature(input: SvixVerificationInput): boolean {
  const key = svixKey(input.secret);
  const id = input.svixId?.trim() ?? '';
  const timestamp = input.timestampHeader?.trim() ?? '';
  const header = input.signatureHeader?.trim() ?? '';
  if (!key || !id || !/^\d+$/.test(timestamp) || !header) return false;
  const now = input.nowSeconds;
  const tolerance = input.toleranceSeconds ?? RESEND_INBOUND_TOLERANCE_SECONDS;
  const ts = Number(timestamp);
  if (!Number.isSafeInteger(ts) || Math.abs(now - ts) > tolerance) return false;

  const signed = Buffer.concat([Buffer.from(`${id}.${timestamp}.`, 'utf8'), input.rawBody]);
  const expected = crypto.createHmac('sha256', key).update(signed).digest();
  let matched = false;
  for (const part of header.split(/\s+/)) {
    const [version, base64] = part.split(',', 2);
    if (version !== 'v1' || !base64) continue;
    const candidate = Buffer.from(base64, 'base64');
    if (candidate.length === expected.length && candidate.toString('base64') === base64 && crypto.timingSafeEqual(candidate, expected)) {
      matched = true;
    }
  }
  return matched;
}

/** Test helper twin of the provider's signing, kept beside the verifier so fixtures sign exactly what is verified. */
export function signSvixPayload(secret: string, svixId: string, timestampSeconds: number, rawBody: Buffer | string): string {
  const key = svixKey(secret);
  if (!key) throw new Error('Svix secret is not base64');
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
  const signed = Buffer.concat([Buffer.from(`${svixId}.${timestampSeconds}.`, 'utf8'), body]);
  return `v1,${crypto.createHmac('sha256', key).update(signed).digest('base64')}`;
}
