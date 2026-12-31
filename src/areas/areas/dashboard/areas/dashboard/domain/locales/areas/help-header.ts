import en from '../en/help-header.json' with { type: 'json' };
import { defineArea } from '../area';

/** The words around a screen's help, on every screen, apart from `support-copy` (the help centre). */
export const helpHeaderWords = /* @__PURE__ */ defineArea('help-header', en);
