import { defineArea } from '../area';
import en from '../en/flo-quality.json';

/**
 * FLO-Q (#1456): the admin quality panel and the recent assistant turns screen.
 * English is registered here; the Hebrew column is downloaded when a screen needs it.
 */
export const floQuality = defineArea('flo-quality', en);
