/** The signing key, the fingerprint and the comparison that every secret of a connected app goes through. */
import crypto from 'node:crypto';

export function agentGrantKey(label: string): Buffer {
  const value = process.env.AGENT_GRANT_SECRET || process.env.SESSION_SECRET;
  if (!value || value.length < 16) throw new Error('SESSION_SECRET (or AGENT_GRANT_SECRET) is required to sign agent grant material');
  return crypto.createHmac('sha256', value).update(`ledgerflow:agent-grant:v1:${label}`).digest();
}

/** The fingerprint kept in place of a code, a refresh token or a connection key; the partner service signs its cursors with it too. */
export const agentDigest = (value: string) => crypto.createHmac('sha256', agentGrantKey('secret')).update(value).digest('hex');

export function constantTimeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}
