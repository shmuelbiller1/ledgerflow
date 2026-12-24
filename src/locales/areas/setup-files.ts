import en from '../en/setup-files.json' with { type: 'json' };
import { defineArea } from '../area';

/** The words people head the columns of their old accounts with, as alternatives (`a|b`). Read by `src/lib/setupFiles.ts`, both languages at once. */
export const setupFilesWords = /* @__PURE__ */ defineArea('setup-files', en);
