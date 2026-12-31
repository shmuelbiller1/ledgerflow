import { defineArea } from '../area';
import en from '../en/screen-help-view.json';

/**
 * I18N-2: the screen-help-view rows (20 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/screen-help-view.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const screenHelpView = defineArea('screen-help-view', en);
