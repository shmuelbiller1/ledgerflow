import { screenTextPart } from '../screenTextPart';
import enScreenPlanningForecast from '../../../locales/en/screen-planning-forecast.json';
import heScreenPlanningForecast from '../../../locales/he/screen-planning-forecast.json';
import { screenPlanningForecast } from '../../../locales/areas/screen-planning-forecast';
import { areaRows } from '../fromJson';

/** G-6: the Cash Forecasting screen. */
export const FORECAST_TEXT = screenTextPart('planning', areaRows(screenPlanningForecast, enScreenPlanningForecast, heScreenPlanningForecast));
