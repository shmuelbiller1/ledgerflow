import en from '../en/certificate-letter.json' with { type: 'json' };
import { defineArea } from '../area';

/** Rows only a screen reads, kept out of `emails` because the server's build carries that one whole. */
export const certificateLetter = /* @__PURE__ */ defineArea('certificate-letter', en);
