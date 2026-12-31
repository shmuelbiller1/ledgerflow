import en from '../en/remedies.json' with { type: 'json' };
import { defineArea } from '../area';

/** What to do about an error: the few rows the first screen reads, apart from `refusals` (every refusal code, loaded later). */
export const remediesWords = /* @__PURE__ */ defineArea('remedies', en);
