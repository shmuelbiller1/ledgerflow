// @generated
import { I as c46 } from '../commandSchemas.generated/creditnote_create';
import { I as c47 } from '../commandSchemas.generated/creditnote_delete';
import { I as c48 } from '../commandSchemas.generated/creditnote_update';
import { S, P } from '../commandSchemas.generated/shared';

export const CREDITNOTE_COMMAND_MANIFEST = [
P({"name":"creditnote.create","area":"creditnote","roles":S.p78,"risk":"normal","description":{"sentence":"Create a credit note and let the server build its ledger entries from the saved document; do not use this command to record a payment or edit an existing credit note.","example":{"creditNote":{"customerId":"customer_123","customerName":"Acme","number":"CN-1001","invoiceId":"invoice_123","date":"2026-11-15","status":"open","amountCents":11000,"remainingCents":11000,"currency":"USD"}},"refusals":S.p318},inputSchema:c46}),
P({"name":"creditnote.delete","area":"creditnote","roles":S.p78,"risk":"normal","description":{"sentence":"Delete a credit note and let the server reverse its live ledger entries; do not use this command to void or write off a document.","example":S.p37,"refusals":S.p318},inputSchema:c47}),
P({"name":"creditnote.update","area":"creditnote","roles":S.p78,"risk":"normal","description":{"sentence":"Update an existing credit note and let the server rebuild or preserve its ledger entries; do not use this command to apply or refund a credit.","example":S.p109,"refusals":S.p318},inputSchema:c48}),
] as const;
