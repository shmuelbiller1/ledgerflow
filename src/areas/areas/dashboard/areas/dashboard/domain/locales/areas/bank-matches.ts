import en from '../en/bank-matches.json';
import { defineArea } from '../area';

/** Bank lines that pay an open invoice or bill. Only the English column is imported here; `useArea` downloads the others. */
export const bankMatches = defineArea('bank-matches', en);
