import en from '../en/report-shared.json' with { type: 'json' };
import { defineArea } from '../area';

/** The rows of `report-words` that the server reads as well: only these travel in the server build. */
export const reportShared = /* @__PURE__ */ defineArea('report-shared', en);
