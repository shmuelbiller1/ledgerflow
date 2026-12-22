import { defineArea } from '../area';
import en from '../en/screen-forensics-audit-trail.json';

/**
 * I18N-2: the screen-forensics-audit-trail rows (22 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/screen-forensics-audit-trail.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const screenForensicsAuditTrail = defineArea('screen-forensics-audit-trail', en);
