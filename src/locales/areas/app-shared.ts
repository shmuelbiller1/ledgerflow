import en from '../en/app-shared.json' with { type: 'json' };
import { defineArea } from '../area';

/** The rows of `app-help` that the server reads as well: only these travel in the server build. */
export const appShared = /* @__PURE__ */ defineArea('app-shared', en);
