// @generated
import { I as c37 } from '../commandSchemas.generated/budget_delete';
import { I as c38 } from '../commandSchemas.generated/budget_save';
import { S, P } from '../commandSchemas.generated/shared';

export const BUDGET_COMMAND_MANIFEST = [
P({"name":"budget.delete","area":"budget","roles":S.p78,"risk":"normal","description":{"sentence":"Remove one budget line; do not use it to remove a posting or an account, which have their own commands.","example":{"id":"budget_rent_2026_11"},"refusals":[{"code":"NOT_FOUND","when":"The objective is not in the selected workspace.","next":"Reload the plan and choose an objective in this workspace."},S.p230],"next":[{"command":"budget.save","label":"Add the plan again"}]},inputSchema:c37}),
P({"name":"budget.save","area":"budget","roles":S.p78,"risk":"normal","description":{"sentence":"Add or change a budget line — a plan for one account over one cycle; do not use it to record spending, which is a posting.","example":{"targetId":"acct_rent","targetType":"account","amountCents":250000,"period":"monthly","startDate":"2026-11-01"},"refusals":[{"code":"INVALID_INPUT","when":"The amount is not whole cents, the cycle is not monthly, quarterly or yearly, or the start date is not a day.","next":"Send the amount in cents and the date as YYYY-MM-DD."},{"code":"NOT_FOUND","when":"The objective being changed is not in the selected workspace.","next":"Reload the plan and choose an objective in this workspace."},S.p230],"next":[{"command":"budget.delete","label":"Remove an objective"}]},inputSchema:c38}),
] as const;
