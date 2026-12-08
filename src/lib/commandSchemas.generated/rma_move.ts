// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p115,"customerId":S.p115,"rmaId":S.p115,"action":{"type":"string","enum":["approve","decline","receive","link-credit-note"]},"expectedStatus":{"type":"string","enum":["requested","approved","declined","received","closed"]},"note":S.p75,"creditNoteId":S.p115,"requestKey":S.p135},"required":["customerId","rmaId","action","expectedStatus","requestKey"],"additionalProperties":false} as const;
