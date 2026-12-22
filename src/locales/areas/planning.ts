import en from '../en/planning.json';
import { defineArea } from '../area';

/** Planning: budgets and forecasts. Only the English column is imported here; `useArea` downloads the others. */
export const planning = defineArea('planning', en);
