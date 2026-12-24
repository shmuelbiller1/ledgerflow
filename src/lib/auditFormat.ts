import { serverAnswer } from '../locales/serverAnswer';
import { auditTime, type DisplayAuditLog } from './auditTime';

export { auditTime, type DisplayAuditLog };

/** What the record says was done, in the language of the screen. */
export function auditDescription(log: DisplayAuditLog | null | undefined): string {
  if (!log) return '';
  if (typeof log.details === 'string') return serverAnswer(log.details);
  if (log.details && typeof log.details === 'object' && log.details.description) {
    return serverAnswer(String(log.details.description));
  }
  return '';
}
