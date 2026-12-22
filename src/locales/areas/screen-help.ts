import { defineArea } from '../area';
import en from '../en/screen-help.json' with { type: 'json' };

/**
 * I18N-2: the sentences a screen's `? Help` dialog shows — English in `src/config/screenHelp.ts` and
 * Hebrew in `src/config/screenHelpHe.ts` until now — as rows of the text table (ids `<group>.<screen>`).
 */
export const screenHelp = defineArea('screen-help', en);
