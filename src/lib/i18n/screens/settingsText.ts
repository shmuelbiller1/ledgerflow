import { screenTextPart } from '../screenTextPart';
import enScreenSettings from '../../../locales/en/screen-settings.json';
import heScreenSettings from '../../../locales/he/screen-settings.json';
import esScreenSettings from '../../../locales/es/screen-settings.json';
import { screenSettings } from '../../../locales/areas/screen-settings';
import { areaRows } from '../fromJson';

/** G-6: the Settings screen (its frame; each section keeps its own words). */
export const SETTINGS_TEXT = screenTextPart('settings', areaRows(screenSettings, enScreenSettings, heScreenSettings, esScreenSettings));
