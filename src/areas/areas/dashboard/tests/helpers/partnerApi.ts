import crypto from 'node:crypto';

export interface PartnerApiResult { status: number; headers: Headers; text: string; json: Record<string, unknown> }

export async function partnerApi(
  base: string, method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {},
): Promise<PartnerApiResult> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      'X-LedgerFlow-Request': '1',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let json: unknown = {};
  try { json = text ? JSON.parse(text) : {}; } catch { /* keep the refusal */ }
  return { status: response.status, headers: response.headers, text, json: (json && typeof json === 'object' ? json : {}) as Record<string, unknown> };
}

export function partnerPkce(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(48).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
}

export function partnerErrorCode(result: PartnerApiResult): string {
  return String((result.json as { code?: string }).code || '');
}
