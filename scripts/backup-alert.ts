/**
 * Redacted backup failure notifications shared by the Drive backup and S-19 verifier.
 * Payloads are recursively redacted; callers must not pass raw provider responses.
 */
import { redact } from './drive-backup-utils';

const SECRET_FIELD = /(?:password|secret|token|apikey|api_key|authorization|service_role|database_url|connection_string)/i;

function redactAlertValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return redact(value);
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) throw new Error('Backup alert result contains a circular value.');
  seen.add(value);
  const result = Array.isArray(value)
    ? value.map(item => redactAlertValue(item, seen))
    : Object.fromEntries(Object.entries(value).map(([key, item]) => [
      redact(key),
      SECRET_FIELD.test(key) ? '[redacted]' : redactAlertValue(item, seen),
    ]));
  seen.delete(value);
  return result;
}

export function validateAlertWebhookUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('BACKUP_ALERT_WEBHOOK_URL must be a valid URL.');
  }
  const isLoopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(isLoopback && parsed.protocol === 'http:')) {
    throw new Error('BACKUP_ALERT_WEBHOOK_URL must use HTTPS outside loopback.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('BACKUP_ALERT_WEBHOOK_URL must not contain embedded credentials.');
  }
  return parsed;
}

export async function sendBackupFailureAlert(
  webhookUrl: string,
  projectRef: string,
  result: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const safeUrl = validateAlertWebhookUrl(webhookUrl);
  const body = JSON.stringify({
    event: 'ledgerflow.backup_verification_failed',
    projectRef: redact(projectRef),
    checkedAt: new Date().toISOString(),
    result: redactAlertValue(result),
  });
  const response = await fetchImpl(safeUrl.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Backup alert webhook returned HTTP ${response.status}.`);
  }
}
