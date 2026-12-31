import { defineArea } from '../area';
import en from '../en/screen-transactions-linked-record.json';

/**
 * I18N-2: the screen-transactions-linked-record rows (61 of them), moved out of the TypeScript file that used to hold them
 * and into `src/locales/{en,he}/screen-transactions-linked-record.json`. Naming the area here puts its English column in the
 * page with the screens that show it, so every row is `t('<id>')` from now on.
 */
export const screenTransactionsLinkedRecord = defineArea('screen-transactions-linked-record', en);
