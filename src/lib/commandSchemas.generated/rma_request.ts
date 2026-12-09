// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p117,"customerId":S.p117,"invoiceId":S.p117,"reason":S.p75,"lines":{"minItems":1,"maxItems":200,"type":"array","items":{"type":"object","properties":{"invoiceLineId":S.p117,"quantity":S.p86},"required":["invoiceLineId","quantity"],"additionalProperties":false}},"requestKey":S.p137},"required":["customerId","invoiceId","reason","lines","requestKey"],"additionalProperties":false} as const;
