import { defineArea } from '../area';
import en from '../en/screen-settings.json';

/**
 * I18N-2: the screen-settings rows (17 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/screen-settings.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const screenSettings = defineArea('screen-settings', en);
