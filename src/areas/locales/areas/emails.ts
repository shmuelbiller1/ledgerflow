import en from '../en/emails.json' with { type: 'json' };
import { defineArea } from '../area';

export const emailsWords = defineArea('emails', en);
