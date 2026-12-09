// @generated
import { I as c6 } from '../commandSchemas.generated/alerts_update';
import { S, P } from '../commandSchemas.generated/shared';

export const ALERTS_COMMAND_MANIFEST = [
P({"name":"alerts.update","area":"alerts","roles":S.p39,"risk":"normal","description":{"sentence":"Change when this workspace is reminded about closing its books, overspent budgets, or low cash; do not use this to change ledger entries.","example":{"cashLowCents":50000,"closeReminderDay":5,"budgetAlerts":true},"refusals":[{"code":"INVALID_INPUT","when":"A setting has the wrong type or an unsupported field was supplied.","next":"Send only cashLowCents, closeReminderDay, and budgetAlerts with the documented types."},{"code":"INVALID_ALERT_SETTINGS","when":"The cash amount or reminder day is outside its allowed range.","next":"Use a nonnegative whole-cent cash amount and a reminder day from 1 to 28, or null to turn a setting off."},S.p221,{"code":"ROLE_REQUIRED","when":"The caller is not an owner or accountant.","next":"Ask a workspace owner or accountant to change alert settings."}]},inputSchema:c6}),
] as const;
