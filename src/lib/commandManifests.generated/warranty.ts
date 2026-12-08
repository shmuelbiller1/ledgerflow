// @generated
import { I as c209 } from '../commandSchemas.generated/warranty_update';
import { S, P } from '../commandSchemas.generated/shared';

export const WARRANTY_COMMAND_MANIFEST = [
P({"name":"warranty.update","area":"warranty","roles":S.p78,"risk":"normal","description":{"sentence":"Set the warranty end date for a serial on an issued invoice and preserve who changed it; do not use this command to change inventory, invoices, or posted amounts.","example":{"candidate":{"id":"w_example","workspaceId":"workspace_123","customerId":"customer_123","invoiceId":"invoice_123","invoiceLineId":"line_1","itemId":"item_1","serial":"SN-100"},"endDate":"2028-01-15"},"refusals":[{"code":"INVALID_INPUT","when":"The selected serial or warranty end date is invalid.","next":"Choose an issued invoice serial and enter a real calendar date."},{"code":"CONFLICT","when":"The customer, invoice line, or serial changed before the update.","next":"Reload the warranty register and select the current serial row."},S.p256]},inputSchema:c209}),
] as const;
