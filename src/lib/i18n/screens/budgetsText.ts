import { screenTextPart } from '../screenTextPart';
import enScreenPlanningBudgets from '../../../locales/en/screen-planning-budgets.json';
import heScreenPlanningBudgets from '../../../locales/he/screen-planning-budgets.json';
import { screenPlanningBudgets } from '../../../locales/areas/screen-planning-budgets';
import { areaRows } from '../fromJson';

/** G-6: the Budgets screen. */
export const BUDGETS_TEXT = screenTextPart('planning', areaRows(screenPlanningBudgets, enScreenPlanningBudgets, heScreenPlanningBudgets));
