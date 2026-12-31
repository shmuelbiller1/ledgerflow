import { defineArea } from '../area';
import en from '../en/screen-forensics-data-health.json';

/**
 * I18N-2: the screen-forensics-data-health rows (17 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/screen-forensics-data-health.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const screenForensicsDataHealth = defineArea('screen-forensics-data-health', en);
