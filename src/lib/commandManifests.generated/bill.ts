// @generated
import { I as c31 } from '../commandSchemas.generated/bill_create';
import { I as c32 } from '../commandSchemas.generated/bill_delete';
import { I as c33 } from '../commandSchemas.generated/bill_spread';
import { I as c34 } from '../commandSchemas.generated/bill_spreadundo';
import { I as c35 } from '../commandSchemas.generated/bill_update';
import { S, P } from '../commandSchemas.generated/shared';

export const BILL_COMMAND_MANIFEST = [
P({"name":"bill.create","area":"bill","roles":S.p78,"risk":"normal","description":{"sentence":"Create a bill and let the server build its ledger entries from the saved document; do not use this command to record a payment or edit an existing bill.","example":{"bill":{"vendorId":"vendor_123","vendorName":"Paper Co","number":"BILL-1001","date":"2026-11-15","dueDate":"2026-12-15","status":"pending","amountCents":11800,"taxAmountCents":1800,"currency":"USD","splits":[{"description":"Paper","amountCents":10000,"accountId":"account_supplies"}]}},"next":S.p142,"refusals":S.p318},inputSchema:c31}),
P({"name":"bill.delete","area":"bill","roles":S.p78,"risk":"normal","description":{"sentence":"Delete a bill and let the server reverse its live ledger entries; do not use this command to void or write off a document.","example":S.p37,"refusals":S.p318},inputSchema:c32}),
P({"name":"bill.spread","area":"bill","roles":S.p78,"risk":"normal","description":{"sentence":"Spread a posted bill's expense over the months it covers; do not use it on a draft bill or to change what the bill costs.","example":{"billId":"bill_123","expenseAccountId":"acc_insurance","amountCents":120000,"months":12},"refusals":[{"code":"CONFLICT","when":"The bill is not posted, is already spread, or its date is in a closed period.","next":"Spread a posted bill that is not spread yet, from an open period."},{"code":"INVALID_INPUT","when":"The amount is more than the bill, the months are outside 2–60, or the account is not an expense account.","next":"Choose an expense account and no more than the bill over 2 to 60 months."},S.p199]},inputSchema:c33}),
P({"name":"bill.spreadundo","area":"bill","roles":S.p78,"risk":"normal","description":{"sentence":"Undo spreading a bill over months while none of its months is closed; do not use it to void the bill.","example":{"billId":"bill_123"},"refusals":[{"code":"CONFLICT","when":"The bill is not spread, or one of its months is closed.","next":"Reopen the month first, or spread a bill that is spread."}]},inputSchema:c34}),
P({"name":"bill.update","area":"bill","roles":S.p78,"risk":"normal","description":{"sentence":"Update an existing bill and let the server rebuild or preserve its ledger entries; do not use this command to apply or refund a credit.","example":S.p109,"next":S.p142,"refusals":S.p318},inputSchema:c35}),
] as const;
