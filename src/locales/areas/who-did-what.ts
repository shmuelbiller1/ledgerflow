import en from '../en/who-did-what.json';
import { defineArea } from '../area';

/** The page "Who did what". Only the English column is imported here; `useArea` downloads the others. */
export const whoDidWhatWords = defineArea('who-did-what', en);
