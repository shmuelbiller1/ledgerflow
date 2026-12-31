import en from '../en/people-shared.json' with { type: 'json' };
import { defineArea } from '../area';

/** The rows of `people-words` that the server reads as well: only these travel in the server build. */
export const peopleShared = /* @__PURE__ */ defineArea('people-shared', en);
