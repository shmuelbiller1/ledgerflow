// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p115,"action":{"type":"string","enum":["create","update","delete"]},"data":S.p171,"postingDay":S.p57,"creditLimitOverride":S.p243,"collection":{"type":"string","enum":["invoices","bills","creditNotes","vendorCredits"]},"docId":{"type":"string","minLength":1,"description":"ID of the invoice, bill, credit note or vendor credit being posted"}},"required":["action","collection","docId"],"additionalProperties":false} as const;
