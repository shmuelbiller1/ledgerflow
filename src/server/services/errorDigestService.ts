import { BRAND } from '../../config/brand';
import { errorMessage } from '../auth/requestUser';
import { getDb, type DocumentData, type Firestore, type QueryDocumentSnapshot } from '../db/firestore';
import { sendErrorDigestEmail, ErrorGroupSummary } from './emailService';
import { sha256Sync } from '../../lib/algorithms';

export interface ProcessErrorDigestOptions {
  hoursBack?: number;
  recipientEmail?: string;
  forceSendZero?: boolean;
  /** Restrict a tenant-specific digest. The scheduled platform-owner run is unscoped and aggregates every book. */
  workspaceId?: string;
  dbOverride?: unknown;
}

export interface ProcessErrorDigestResult {
  processed: boolean;
  totalErrors: number;
  uniqueErrors: number;
  delivered: boolean;
  recipient: string;
  provider?: string;
  error?: string;
  groups: ErrorGroupSummary[];
}

/**
 * Generates a deterministic fingerprint key for error grouping.
 * Normalizes dynamic identifiers (UUIDs, IDs, digits, quotes) and incorporates
 * normalized top stack frame signatures.
 */
export function generateErrorFingerprint(source: string, message: string, stack?: string): string {
  const safeSource = typeof source === 'string' ? source : 'frontend';
  const safeMessage = typeof message === 'string' && message ? message : 'Unknown error';

  // Deterministic normalization pipeline:
  // 1. UUIDs & long hex identifiers -> <id>
  let normalizedMsg = safeMessage
    .replace(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/gi, '<id>')
    .replace(/\b[a-f0-9]{24,32}\b/gi, '<id>');

  // 2. Numeric runs -> #
  normalizedMsg = normalizedMsg.replace(/\b\d+\b/g, '#');

  // 3. Quoted strings -> <str>
  normalizedMsg = normalizedMsg
    .replace(/"[^"]*"/g, '"<str>"')
    .replace(/'[^']*'/g, "'<str>'");

  // 4. Normalize whitespace
  normalizedMsg = normalizedMsg.replace(/\s+/g, ' ').trim();

  // 5. Normalize top stack frames if present (top 3 frames, paths preserved, line/column stripped)
  let stackSignature = '';
  if (typeof stack === 'string' && stack) {
    const lines = stack.split('\n')
      .map(l => l.trim())
      .filter(l => l.startsWith('at ') || l.includes('@'));

    const topFrames = lines.slice(0, 3).map(frame => {
      return frame
        .replace(/:\d+:\d+/g, '')
        .replace(/:\d+/g, '')
        .split('?')[0];
    });

    if (topFrames.length > 0) {
      stackSignature = '::' + topFrames.join('|');
    }
  }

  const canonicalSignature = `${safeSource}::${normalizedMsg}${stackSignature}`;
  return sha256Sync(canonicalSignature);
}

function safeErrorTimestamp(value: unknown): string | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  // Keep the stored representation for compatibility; ordering below uses parsed time rather than
  // lexicographic text, so offsets and optional fractional seconds remain correct.
  return typeof value === 'string' ? value.trim() : date.toISOString();
}

function safeErrorText(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value : fallback;
}

/**
 * Pure aggregation function: groups raw telemetry documents by normalized signature fingerprint,
 * orders by frequency descending, and preserves worst-case severity and timestamps.
 * Rows without a valid timestamp or with malformed metadata are not allowed to crash a digest.
 */
export function aggregateErrorSignatures(rawDocs: DocumentData[]): {
  groups: ErrorGroupSummary[];
  totalErrors: number;
  uniqueErrors: number;
} {
  const groupMap = new Map<string, ErrorGroupSummary>();
  let totalErrors = 0;

  for (const doc of rawDocs) {
    if (!doc || typeof doc !== 'object') continue;
    const timestamp = safeErrorTimestamp(doc.createdAt);
    if (!timestamp) continue;
    totalErrors += 1;
    const msg = safeErrorText(doc.message, 'Unknown error').trim() || 'Unknown error';
    const source = safeErrorText(doc.source, 'frontend');
    const severity = safeErrorText(doc.severity, 'error');
    const rawStack = doc.stack || doc.componentStack;
    const stack = typeof rawStack === 'string' && rawStack ? rawStack : undefined;
    const key = generateErrorFingerprint(source, msg, stack);

    const existing = groupMap.get(key);
    if (!existing) {
      groupMap.set(key, {
        fingerprint: key,
        message: msg,
        count: 1,
        source,
        severity,
        firstSeen: timestamp,
        lastSeen: timestamp,
        sampleStack: stack,
        sampleUrl: doc.url || undefined
      });
    } else {
      existing.count += 1;
      if (Date.parse(timestamp) < Date.parse(existing.firstSeen)) existing.firstSeen = timestamp;
      if (Date.parse(timestamp) > Date.parse(existing.lastSeen)) existing.lastSeen = timestamp;
      if (severity === 'fatal' || (severity === 'error' && existing.severity !== 'fatal')) {
        existing.severity = severity;
      }
      if (!existing.sampleStack && stack) {
        existing.sampleStack = stack;
      }
    }
  }

  const groups = Array.from(groupMap.values()).sort((a, b) => b.count - a.count);
  return {
    groups,
    totalErrors,
    uniqueErrors: groups.length
  };
}

/** Keep only safe grouping metadata in a digest result; raw telemetry stays in the private error log. */
export function redactErrorGroups(groups: ErrorGroupSummary[]): ErrorGroupSummary[] {
  const sources = new Set(['frontend', 'anonymous_frontend', 'backend', 'api', 'worker', 'network']);
  const severities = new Set(['error', 'warning', 'fatal']);
  return groups.map(group => {
    const source = typeof group.source === 'string' && sources.has(group.source) ? group.source : 'unknown';
    const severity = typeof group.severity === 'string' && severities.has(group.severity) ? group.severity : 'error';
    const suppliedFingerprint = typeof group.fingerprint === 'string' && /^[a-f0-9]{64}$/i.test(group.fingerprint)
      ? group.fingerprint.toLowerCase()
      : undefined;
    return {
      fingerprint: suppliedFingerprint || generateErrorFingerprint(
        typeof group.source === 'string' ? group.source : 'frontend',
        typeof group.message === 'string' ? group.message : 'Unknown error',
        typeof group.sampleStack === 'string' ? group.sampleStack : undefined,
      ),
      count: Number.isFinite(Number(group.count)) ? Math.max(0, Math.trunc(Number(group.count))) : 0,
      source,
      severity,
      firstSeen: safeErrorTimestamp(group.firstSeen) || '',
      lastSeen: safeErrorTimestamp(group.lastSeen) || '',
    };
  });
}

/**
 * Aggregates error signatures from Firestore errorLogs over the specified time period
 * and dispatches a grouped digest summary via emailService.
 */
export async function processErrorDigest(options?: ProcessErrorDigestOptions): Promise<ProcessErrorDigestResult> {
  const requestedHours = Number(options?.hoursBack);
  const hoursBack = Number.isFinite(requestedHours) && requestedHours > 0 ? requestedHours : 24;
  const cutoffTime = new Date(Date.now() - hoursBack * 60 * 60 * 1000).toISOString();
  const requestedRecipient = typeof options?.recipientEmail === 'string' ? options.recipientEmail.trim() : '';
  const recipient = requestedRecipient || process.env.ADMIN_ALERT_EMAIL || process.env.EMAIL_FROM || `admin@${BRAND.domain}`;

  const db = (options?.dbOverride as Firestore | undefined) || getDb();
  
  try {
    const snap = await db.collection('errorLogs')
      .where('createdAt', '>=', cutoffTime)
      .get();

    const allDocs = snap.docs.map((d: QueryDocumentSnapshot) => d.data()).filter((doc): doc is DocumentData => Boolean(doc && typeof doc === 'object'));
    const scope = typeof options?.workspaceId === 'string' ? options.workspaceId.trim() : '';
    // The scheduled job has no tenant scope: it is the platform owner's aggregate, not an
    // anonymous-only feed. Keep signed-in workspace failures in that aggregate. A caller that
    // explicitly names a workspace gets only that tenant's rows; redaction below is the boundary
    // that prevents raw telemetry or tenant identifiers crossing into the email/result.
    const rawDocs = scope
      ? allDocs.filter(doc => (typeof doc.workspaceId === 'string' ? doc.workspaceId : '') === scope)
      : allDocs;

    const aggregated = aggregateErrorSignatures(rawDocs);
    if (aggregated.totalErrors === 0) {
      if (options?.forceSendZero) {
        try {
          const delivery = await sendErrorDigestEmail({
            toEmail: recipient,
            periodHours: hoursBack,
            totalErrors: 0,
            uniqueErrors: 0,
            groups: []
          });
          return {
            processed: true,
            totalErrors: 0,
            uniqueErrors: 0,
            delivered: delivery.delivered,
            recipient,
            provider: delivery.provider,
            groups: []
          };
        } catch (err) {
          return {
            processed: true,
            totalErrors: 0,
            uniqueErrors: 0,
            delivered: false,
            recipient,
            error: errorMessage(err) || String(err),
            groups: []
          };
        }
      }

      return {
        processed: true,
        totalErrors: 0,
        uniqueErrors: 0,
        delivered: false,
        recipient,
        groups: []
      };
    }

    // Group privately, then remove raw message/stack/URL fields from every result and outbound group.
    const groups = redactErrorGroups(aggregated.groups);
    const { totalErrors, uniqueErrors } = aggregated;

    let delivered = false;
    let provider: string | undefined;
    let deliveryError: string | undefined;

    try {
      const delivery = await sendErrorDigestEmail({
        toEmail: recipient,
        periodHours: hoursBack,
        totalErrors,
        uniqueErrors,
        groups
      });
      delivered = delivery.delivered;
      provider = delivery.provider;
    } catch (sendErr) {
      deliveryError = errorMessage(sendErr) || String(sendErr);
      console.warn(`[ErrorDigestService] Error digest delivery skipped or failed (${deliveryError}). Digest summary: ${totalErrors} errors across ${uniqueErrors} signatures.`);
    }

    return {
      processed: true,
      totalErrors,
      uniqueErrors,
      delivered,
      recipient,
      provider,
      error: deliveryError,
      groups
    };
  } catch (dbErr) {
    console.error('[ErrorDigestService] Failed to query errorLogs collection:', dbErr);
    return {
      processed: false,
      totalErrors: 0,
      uniqueErrors: 0,
      delivered: false,
      recipient,
      error: errorMessage(dbErr) || String(dbErr),
      groups: []
    };
  }
}
