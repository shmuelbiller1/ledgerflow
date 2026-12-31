import en from '../en/party-words.json' with { type: 'json' };
import { defineArea } from '../area';

export const partyWords = /* @__PURE__ */ defineArea('party-words', en);
