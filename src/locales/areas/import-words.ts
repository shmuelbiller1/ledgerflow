import en from '../en/import-words.json' with { type: 'json' };
import { defineArea } from '../area';

export const importWords = /* @__PURE__ */ defineArea('import-words', en);
