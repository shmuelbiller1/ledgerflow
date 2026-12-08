// @generated
import { I as c140 } from '../commandSchemas.generated/portal_linkcreate';
import { I as c141 } from '../commandSchemas.generated/portal_linkrevoke';
import { S, P } from '../commandSchemas.generated/shared';

export const PORTAL_COMMAND_MANIFEST = [
P({"name":"portal.linkcreate","area":"portal","roles":S.p78,"risk":"normal","description":{"sentence":"Mint the private link a customer uses to see their own invoices and balance; do not send it to anyone but that customer — it is a way into their account.","example":S.p40,"refusals":S.p279},inputSchema:c140}),
P({"name":"portal.linkrevoke","area":"portal","roles":S.p78,"risk":"normal","description":{"sentence":"Turn off a customer's portal link so it stops working; do not use it to hide an invoice — void or correct the invoice instead.","example":S.p40,"refusals":S.p279},inputSchema:c141}),
] as const;
