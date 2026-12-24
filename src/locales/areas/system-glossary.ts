import en from '../en/system-glossary.json' with { type: 'json' };
import { defineArea } from '../area';

/** The words the first screen takes from the glossary, apart from `glossary` (the help list, loaded later). */
export const systemGlossaryWords = /* @__PURE__ */ defineArea('system-glossary', en);
