import en from '../en/delivery-note.json' with { type: 'json' };
import he from '../he/delivery-note.json' with { type: 'json' };
import es from '../es/delivery-note.json' with { type: 'json' };
import { deliveryNote } from '../areas/delivery-note';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `delivery-note` rows, for words read in a language the caller names (see fromJson.ts). */
export const deliveryNoteRows = /* @__PURE__ */ areaMap(deliveryNote, en, he, es);
export { deliveryNote };
