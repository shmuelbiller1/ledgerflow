import en from '../en/lists.json' with { type: 'json' };
import { defineArea } from '../area';

/** The words every list has: column headings, paging, search. */
export const listsWords = defineArea('lists', en);
