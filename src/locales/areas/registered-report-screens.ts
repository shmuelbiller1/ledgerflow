import en from '../en/registered-report-screens.json' with { type: 'json' };
import { defineArea } from '../area';

/** Rows only a screen reads, kept out of `registered-reports` because the server's build carries that one whole. */
export const registeredReportScreens = /* @__PURE__ */ defineArea('registered-report-screens', en);
