// @generated
import { I as c203 } from '../commandSchemas.generated/vendorcredit_create';
import { I as c204 } from '../commandSchemas.generated/vendorcredit_delete';
import { I as c205 } from '../commandSchemas.generated/vendorcredit_update';
import { S, P } from '../commandSchemas.generated/shared';

export const VENDORCREDIT_COMMAND_MANIFEST = [
P({"name":"vendorcredit.create","area":"vendorcredit","roles":S.p78,"risk":"normal","description":{"sentence":"Create a vendor credit and let the server build its ledger entries from the saved document; do not use this command to record a payment or edit an existing vendor credit.","example":{"vendorCredit":{"vendorId":"vendor_123","vendorName":"Paper Co","number":"VC-1001","billId":"bill_123","date":"2026-11-15","status":"open","amountCents":11800,"remainingCents":11800,"currency":"USD"}},"refusals":S.p318},inputSchema:c203}),
P({"name":"vendorcredit.delete","area":"vendorcredit","roles":S.p78,"risk":"normal","description":{"sentence":"Delete a vendor credit and let the server reverse its live ledger entries; do not use this command to void or write off a document.","example":S.p37,"refusals":S.p318},inputSchema:c204}),
P({"name":"vendorcredit.update","area":"vendorcredit","roles":S.p78,"risk":"normal","description":{"sentence":"Update an existing vendor credit and let the server rebuild or preserve its ledger entries; do not use this command to apply or refund a credit.","example":S.p109,"refusals":S.p318},inputSchema:c205}),
] as const;
