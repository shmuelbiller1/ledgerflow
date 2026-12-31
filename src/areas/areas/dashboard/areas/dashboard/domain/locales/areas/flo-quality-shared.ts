import en from '../en/flo-quality-shared.json' with { type: 'json' };
import { defineArea } from '../area';

/** The rows of `flo-quality` that the server reads as well: only these travel in the server build. */
export const floQualityShared = /* @__PURE__ */ defineArea('flo-quality-shared', en);
