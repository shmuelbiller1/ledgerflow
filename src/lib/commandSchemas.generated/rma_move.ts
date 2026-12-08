// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p116,"customerId":S.p116,"rmaId":S.p116,"action":{"type":"string","enum":["approve","decline","receive","link-credit-note"]},"expectedStatus":{"type":"string","enum":["requested","approved","declined","received","closed"]},"note":S.p75,"creditNoteId":S.p116,"requestKey":S.p136},"required":["customerId","rmaId","action","expectedStatus","requestKey"],"additionalProperties":false} as const;
