// @generated
import { I as c165 } from '../commandSchemas.generated/revenue_recognize';
import { S, P } from '../commandSchemas.generated/shared';

export const REVENUE_COMMAND_MANIFEST = [
P({"name":"revenue.recognize","area":"revenue","roles":S.p78,"allowPlatformAdmin":true,"risk":"normal","description":{"sentence":"Recognise revenue under ASC 606, moving an amount out of the deferred balance and into income; do not use it to invoice a customer — that is an invoice.","example":{"amountCents":250000,"deferredAccountId":"acc_deferred","revenueAccountId":"acc_revenue","contractId":"C-14","periodId":"2026-01","date":"2026-01-31"},"refusals":[{"code":"INVALID_INPUT","when":"The amount is not a positive whole number of cents, or an account or the date is missing.","next":"Send the amount in whole cents, both accounts and a YYYY-MM-DD date."},S.p254,S.p251,S.p261]},inputSchema:c165}),
] as const;
