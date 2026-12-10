import type { ScreenTextPart } from '../screenText';
import { AUDIT_TRAIL_TEXT } from './auditTrailText';
import { BUDGETS_TEXT } from './budgetsText';
import { DASHBOARD_TEXT } from './dashboardText';
import { DATA_HEALTH_TEXT } from './dataHealthText';
import { FORECAST_TEXT } from './forecastText';
import { FORENSIC_AUDIT_TEXT } from './forensicAuditText';
import { HELP_VIEW_TEXT } from './helpViewText';
import { JOURNAL_TOOLBAR_TEXT } from './journalToolbarText';
import { SETTINGS_TEXT } from './settingsText';
import { SUPPORT_VIEW_TEXT } from './supportViewText';

/**
 * G-6: every screen whose words live in a module of its own. Read only by `allScreenTranslations.ts` (the
 * Accessibility & language panel and the guard tests); a screen imports its own module, never this list.
 */
export const SCREEN_TEXT_PARTS: readonly ScreenTextPart[] = [
  DASHBOARD_TEXT,
  JOURNAL_TOOLBAR_TEXT,
  BUDGETS_TEXT,
  FORECAST_TEXT,
  FORENSIC_AUDIT_TEXT,
  AUDIT_TRAIL_TEXT,
  DATA_HEALTH_TEXT,
  SETTINGS_TEXT,
  HELP_VIEW_TEXT,
  SUPPORT_VIEW_TEXT,
];
