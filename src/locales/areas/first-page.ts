import en from '../en/first-page.json' with { type: 'json' };
import { defineArea } from '../area';

/** Words of the new first page, kept in their own area so it does not grow the table of an open screen. */
export const firstPageWords = defineArea('first-page', en);
