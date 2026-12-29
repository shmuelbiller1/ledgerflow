import en from '../en/email-inbox.json';
import { defineArea } from '../area';

/** The business email inbox (K-35). Only the English column is imported here; `useArea` downloads the others. */
export const emailInbox = defineArea('email-inbox', en);
