import type { ScreenTextPart } from '../screenTextPart';
import { DRILL_DOWN_TEXT } from './drillDownText';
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
import { LINKED_RECORD_TEXT } from './linkedRecordText';
import { RECORD_NOTES_TEXT } from './recordNotesText';
import { ATTACHMENTS_TEXT } from './attachmentsText';

/**
 * G-6: every screen whose words live in a module of its own. Read only at build time
 * (scripts/screen-text-coverage.ts writes it into `screen-text-parts.json` for the Accessibility & language panel)
 * and by the guard tests; a screen imports its own module, never this list.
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
  ATTACHMENTS_TEXT,
  RECORD_NOTES_TEXT,
  LINKED_RECORD_TEXT,
  DRILL_DOWN_TEXT,
];
