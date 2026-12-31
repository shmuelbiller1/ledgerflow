import { screenTextPart } from '../screenTextPart';
import enScreenSupport from '../../../locales/en/screen-support.json';
import heScreenSupport from '../../../locales/he/screen-support.json';
import { screenSupport } from '../../../locales/areas/screen-support';
import { areaRows } from '../fromJson';

/** G-6: the Support screen. */
export const SUPPORT_VIEW_TEXT = screenTextPart('support', areaRows(screenSupport, enScreenSupport, heScreenSupport));
