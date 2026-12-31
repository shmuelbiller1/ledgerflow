import en from '../en/setup-emails.json';
import { defineArea } from '../area';

/** The switch for the day 1, 3 and 7 setup emails (#1223). Only the English column is imported here; `useArea` downloads the others. */
export const setupEmails = defineArea('setup-emails', en);
