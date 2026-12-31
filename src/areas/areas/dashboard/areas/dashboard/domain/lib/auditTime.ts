export interface DisplayAuditLog { details?: string | { description?: unknown } | null; timestamp?: string | number | { toDate(): Date } }

/** When an audit record was made. Apart from `auditFormat.ts`, whose words are for a screen: the server reads this one too. */
export function auditTime(log: DisplayAuditLog | null | undefined): Date | null {
  if (!log || !log.timestamp) return null;
  if (typeof log.timestamp === 'string') {
    const d = new Date(log.timestamp);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof (log.timestamp as { toDate?: unknown }).toDate === 'function') {
    try {
      const d = (log.timestamp as { toDate(): Date }).toDate();
      return Number.isNaN(d.getTime()) ? null : d;
    } catch {
      return null;
    }
  }
  if (typeof log.timestamp === 'number') {
    const d = new Date(log.timestamp);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}
