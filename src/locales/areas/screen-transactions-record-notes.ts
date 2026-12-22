import { defineArea } from '../area';
import en from '../en/screen-transactions-record-notes.json';

/**
 * I18N-2: the screen-transactions-record-notes rows (32 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/screen-transactions-record-notes.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const screenTransactionsRecordNotes = defineArea('screen-transactions-record-notes', en);
