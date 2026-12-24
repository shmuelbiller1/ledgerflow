import en from '../en/stock-shared.json' with { type: 'json' };
import { defineArea } from '../area';

/** The rows of `stock-words` that the server reads as well: only these travel in the server build. */
export const stockShared = /* @__PURE__ */ defineArea('stock-shared', en);
