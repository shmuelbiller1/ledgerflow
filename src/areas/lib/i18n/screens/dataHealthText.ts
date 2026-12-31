import { screenTextPart } from '../screenTextPart';
import enScreenForensicsDataHealth from '../../../locales/en/screen-forensics-data-health.json';
import heScreenForensicsDataHealth from '../../../locales/he/screen-forensics-data-health.json';
import { screenForensicsDataHealth } from '../../../locales/areas/screen-forensics-data-health';
import { areaRows } from '../fromJson';

/** G-6: the Data health screen (its frame; each check's own words come from src/lib/dataChecks.ts). */
export const DATA_HEALTH_TEXT = screenTextPart('forensics', areaRows(screenForensicsDataHealth, enScreenForensicsDataHealth, heScreenForensicsDataHealth));
