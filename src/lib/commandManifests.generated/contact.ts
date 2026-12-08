// @generated
import { I as c44 } from '../commandSchemas.generated/contact_delete';
import { I as c45 } from '../commandSchemas.generated/contact_merge';
import { S, P } from '../commandSchemas.generated/shared';

export const CONTACT_COMMAND_MANIFEST = [
P({"name":"contact.delete","area":"contact","roles":S.p78,"risk":"normal","description":{"sentence":"Delete a customer or vendor that nothing refers to; do not use it to remove one that has documents — merge it into another instead.","example":{"side":"vendor","id":"ven_1"},"refusals":[{"code":"CONFLICT","when":"A document, payment or balance still refers to the contact.","next":"Merge it into another contact, or remove what refers to it first."},{"code":"NOT_FOUND","when":"No such customer or vendor in this workspace.","next":"Reload the list."},S.p201]},inputSchema:c44}),
P({"name":"contact.merge","area":"contact","roles":S.p39,"risk":"high","description":{"sentence":"Merge two duplicate customers or vendors into the one to keep, moving their documents and balance; do not use it to correct a name — edit the contact.","example":{"side":"customer","keepId":"cus_1","mergeId":"cus_2"},"refusals":[{"code":"INVALID_INPUT","when":"The side is not customer or vendor, or an id is missing.","next":"Name the side and both ids."},{"code":"CONFLICT","when":"The two are the same record, or one is referred to by something a merge cannot move, or they share no name, email or tax number and the person has not confirmed they are the same business.","next":"Pick the record to keep, or ask the person to confirm they are the same business (confirmSameBusiness)."},S.p210]},inputSchema:c45}),
] as const;
