import { screenTextPart } from '../screenTextPart';
import enScreenHelpView from '../../../locales/en/screen-help-view.json';
import heScreenHelpView from '../../../locales/he/screen-help-view.json';
import { screenHelpView } from '../../../locales/areas/screen-help-view';
import { areaRows } from '../fromJson';

/** G-6: the Help & Guide screen (its frame; the guide articles keep their own EN/HE text). */
export const HELP_VIEW_TEXT = screenTextPart('help', areaRows(screenHelpView, enScreenHelpView, heScreenHelpView));
