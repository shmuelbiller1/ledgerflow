import en from '../en/people-words.json' with { type: 'json' };
import { defineArea } from '../area';

export const peopleWords = /* @__PURE__ */ defineArea('people-words', en);
