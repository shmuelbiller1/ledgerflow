import { screenTextPart } from '../screenTextPart';
import enScreenOverviewDashboard from '../../../locales/en/screen-overview-dashboard.json';
import heScreenOverviewDashboard from '../../../locales/he/screen-overview-dashboard.json';
import { screenOverviewDashboard } from '../../../locales/areas/screen-overview-dashboard';
import { areaRows } from '../fromJson';

/** G-6: the Dashboard (Overview) screen. */
export const DASHBOARD_TEXT = screenTextPart('overview', areaRows(screenOverviewDashboard, enScreenOverviewDashboard, heScreenOverviewDashboard));
