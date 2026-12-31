import en from '../en/setup-files.json' with { type: 'json' };
import he from '../he/setup-files.json' with { type: 'json' };
import es from '../es/setup-files.json' with { type: 'json' };
import { setupFilesWords } from '../areas/setup-files';
import { areaMap } from '../../lib/i18n/fromJson';

/** Every language of the `setup-files` rows: an old file is read in both, whatever language the screen is in. */
export const setupFilesRows = areaMap(setupFilesWords, en, he, es);
