import en from '../en/record-shared.json' with { type: 'json' };
import { defineArea } from '../area';

/** The rows of `record-words` that the server reads as well: only these travel in the server build. */
export const recordShared = /* @__PURE__ */ defineArea('record-shared', en);
