// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p117,"customerId":S.p117,"rmaId":S.p117,"action":{"type":"string","enum":["approve","decline","receive","link-credit-note"]},"expectedStatus":{"type":"string","enum":["requested","approved","declined","received","closed"]},"note":S.p75,"creditNoteId":S.p117,"requestKey":S.p137},"required":["customerId","rmaId","action","expectedStatus","requestKey"],"additionalProperties":false} as const;
