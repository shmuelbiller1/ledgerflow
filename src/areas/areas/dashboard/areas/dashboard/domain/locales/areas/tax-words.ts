import en from '../en/tax-words.json' with { type: 'json' };
import { defineArea } from '../area';

export const taxWords = /* @__PURE__ */ defineArea('tax-words', en);
