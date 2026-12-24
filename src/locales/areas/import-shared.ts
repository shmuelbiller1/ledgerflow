import en from '../en/import-shared.json' with { type: 'json' };
import { defineArea } from '../area';

/** The rows of `import-words` that the server reads as well: only these travel in the server build. */
export const importShared = /* @__PURE__ */ defineArea('import-shared', en);
