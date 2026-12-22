import { screenTextPart } from '../screenTextPart';
import enScreenForensicsAudit from '../../../locales/en/screen-forensics-audit.json';
import heScreenForensicsAudit from '../../../locales/he/screen-forensics-audit.json';
import { screenForensicsAudit } from '../../../locales/areas/screen-forensics-audit';
import { areaRows } from '../fromJson';

/** G-6: the Audit Intelligence (forensic audit) screen. */
export const FORENSIC_AUDIT_TEXT = screenTextPart('forensics', areaRows(screenForensicsAudit, enScreenForensicsAudit, heScreenForensicsAudit));
