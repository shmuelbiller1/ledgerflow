import en from '../en/delivery-note.json' with { type: 'json' };
import { defineArea } from '../area';

/** Rows only a screen reads, kept out of `documents` because the server's build carries that one whole. */
export const deliveryNote = /* @__PURE__ */ defineArea('delivery-note', en);
