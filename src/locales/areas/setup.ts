import { defineArea } from '../area';
import en from '../en/setup.json';

/**
 * I18N-2: the setup rows (the words of the setup screen), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/setup.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const setup = defineArea('setup', en);
