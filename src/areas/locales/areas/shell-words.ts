import en from '../en/shell-words.json' with { type: 'json' };
import { defineArea } from '../area';

/** What the frame around every screen says (menus, header, dialogs opened from it), apart from the screens' own areas so opening the app does not download those. */
export const shellWords = /* @__PURE__ */ defineArea('shell-words', en);
