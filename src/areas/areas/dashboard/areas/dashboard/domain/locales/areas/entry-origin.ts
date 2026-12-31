import en from '../en/entry-origin.json';
import { defineArea } from '../area';

/** How an entry came in. Only the English column is imported here; `useArea` downloads the others. */
export const entryOriginWords = defineArea('entry-origin', en);
