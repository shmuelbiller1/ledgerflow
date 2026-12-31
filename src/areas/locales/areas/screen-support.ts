import { defineArea } from '../area';
import en from '../en/screen-support.json';

/**
 * I18N-2: the screen-support rows (59 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/screen-support.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const screenSupport = defineArea('screen-support', en);
