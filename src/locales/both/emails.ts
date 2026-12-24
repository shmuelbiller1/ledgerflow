import en from '../en/emails.json' with { type: 'json' };
import he from '../he/emails.json' with { type: 'json' };
import es from '../es/emails.json' with { type: 'json' };
import { emailsWords } from '../areas/emails';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `emails` rows, for words read in a language the caller names (see fromJson.ts). */
export const emailsRows = areaMap(emailsWords, en, he, es);
export { emailsWords };
