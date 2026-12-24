import en from '../en/tax-shared.json' with { type: 'json' };
import { defineArea } from '../area';

/** The rows of `tax-words` that the server reads as well: only these travel in the server build. */
export const taxShared = /* @__PURE__ */ defineArea('tax-shared', en);
