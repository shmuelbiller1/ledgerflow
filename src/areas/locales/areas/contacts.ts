import en from '../en/contacts.json' with { type: 'json' };
import { defineArea } from '../area';

export const contactsWords = defineArea('contacts', en);
