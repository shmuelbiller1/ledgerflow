// @generated
import { I as c203 } from '../commandSchemas.generated/vendor_balance';
import { I as c204 } from '../commandSchemas.generated/vendor_create';
import { I as c205 } from '../commandSchemas.generated/vendor_update';
import { S, P } from '../commandSchemas.generated/shared';

export const VENDOR_COMMAND_MANIFEST = [
P({"name":"vendor.balance","area":"vendor","roles":S.p78,"risk":"normal","description":{"sentence":"Recompute the stored balance of a vendor (what we still owe) from the open documents the workspace holds, so a cached total cannot disagree with the records; do not use it to post, pay or settle anything.","example":{"id":"vendor_123"},"refusals":S.p300,"next":S.p131},inputSchema:c203}),
P({"name":"vendor.create","area":"vendor","roles":S.p78,"risk":"normal","description":{"sentence":"Create a vendor contact for bills and payments; do not use this command to record a bill payment or change a vendor balance.","next":S.p131,"example":{"vendor":{"name":"Paper Co","category":"Office Supplies","currency":"USD"}},"refusals":[{"code":"INVALID_INPUT","when":"The vendor name or a supplied profile field is invalid.","next":"Correct the vendor details and retry."},{"code":"DUPLICATE_RECORD","when":"The supplied vendor id is already used.","next":"Choose a new id or load the existing vendor."}]},inputSchema:c204}),
P({"name":"vendor.update","area":"vendor","roles":S.p78,"risk":"normal","description":{"sentence":"Update a vendor profile without changing its server-managed balance or recording a bill payment.","next":S.p131,"example":{"id":"vendor_123","data":{"email":"ap@example.test","category":"Office Supplies"}},"refusals":[{"code":"INVALID_INPUT","when":"The vendor id or one of the supplied fields is invalid.","next":"Correct the vendor details and retry."},{"code":"NOT_FOUND","when":"The vendor is not in the selected workspace.","next":"Reload the workspace and choose an existing vendor."}]},inputSchema:c205}),
] as const;
