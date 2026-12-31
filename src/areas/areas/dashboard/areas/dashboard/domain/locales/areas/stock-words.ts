import en from '../en/stock-words.json' with { type: 'json' };
import { defineArea } from '../area';

export const stockWords = /* @__PURE__ */ defineArea('stock-words', en);
