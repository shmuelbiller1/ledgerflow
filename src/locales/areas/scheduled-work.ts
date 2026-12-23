import en from '../en/scheduled-work.json';
import { defineArea } from '../area';

/** Daily work an owner can turn on. Only the English column is imported here; `useArea` downloads the others. */
export const scheduledWork = defineArea('scheduled-work', en);
