import en from '../en/notices.json' with { type: 'json' };
import { defineArea } from '../area';

/**
 * What the bell says, and the words the server puts inside a sentence (`draft`, `owner`). Apart from `server-answers`
 * because the server emails the same notices in the language of the person, so its build carries these rows.
 */
export const noticesWords = /* @__PURE__ */ defineArea('notices', en);
