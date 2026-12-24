import en from '../en/insight-shared.json' with { type: 'json' };
import { defineArea } from '../area';

/** The rows of `insight-words` that the server reads as well: only these travel in the server build. */
export const insightShared = /* @__PURE__ */ defineArea('insight-shared', en);
