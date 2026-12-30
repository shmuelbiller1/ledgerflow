import { screenTextPart } from '../screenTextPart';
import enScreenForensicsAuditTrail from '../../../locales/en/screen-forensics-audit-trail.json';
import heScreenForensicsAuditTrail from '../../../locales/he/screen-forensics-audit-trail.json';
import esScreenForensicsAuditTrail from '../../../locales/es/screen-forensics-audit-trail.json';
import { screenForensicsAuditTrail } from '../../../locales/areas/screen-forensics-audit-trail';
import { areaRows } from '../fromJson';

/** G-6: the Audit Trail screen. */
export const AUDIT_TRAIL_TEXT = screenTextPart('forensics', areaRows(screenForensicsAuditTrail, enScreenForensicsAuditTrail, heScreenForensicsAuditTrail, esScreenForensicsAuditTrail));
