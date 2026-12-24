import { serverAnswer } from '../locales/serverAnswer';
import { auditTime, type DisplayAuditLog } from './auditTime';

export { auditTime, type DisplayAuditLog };

/** What the record says was done, word for word as it was recorded: for files and other evidence. */
export function recordedDescription(log: DisplayAuditLog | null | undefined): string {
  if (!log) return '';
  if (typeof log.details === 'string') return log.details;
  if (log.details && typeof log.details === 'object' && log.details.description) {
    return String(log.details.description);
  }
  return '';
}

/** The same in the language of the screen; never for a file an auditor compares with the record. */
export function auditDescription(log: DisplayAuditLog | null | undefined): string {
  return serverAnswer(recordedDescription(log));
}
