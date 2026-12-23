import en from '../en/correct-currency.json';
import { defineArea } from '../area';

/** Settings → Currencies: correcting a home currency picked wrong. Only the English column is imported here; `useArea` downloads the others. */
export const correctCurrency = defineArea('correct-currency', en);
