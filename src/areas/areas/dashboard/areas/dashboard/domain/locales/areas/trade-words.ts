import en from '../en/trade-words.json' with { type: 'json' };
import { defineArea } from '../area';

export const tradeWords = /* @__PURE__ */ defineArea('trade-words', en);
