import { defineArea } from '../area';
import en from '../en/screen-transactions-attachments.json';

/**
 * I18N-2: the screen-transactions-attachments rows (21 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/screen-transactions-attachments.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const screenTransactionsAttachments = defineArea('screen-transactions-attachments', en);
