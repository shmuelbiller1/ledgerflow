import { defineArea } from '../area';
import en from '../en/setup-instructions.json' with { type: 'json' };

/** The one setup instruction text, read by the setup window, Flo and a connected AI. */
export const setupInstructionsWords = /* @__PURE__ */ defineArea('setup-instructions', en);
