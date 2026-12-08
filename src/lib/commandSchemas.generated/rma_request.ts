// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p115,"customerId":S.p115,"invoiceId":S.p115,"reason":S.p75,"lines":{"minItems":1,"maxItems":200,"type":"array","items":{"type":"object","properties":{"invoiceLineId":S.p115,"quantity":S.p85},"required":["invoiceLineId","quantity"],"additionalProperties":false}},"requestKey":S.p135},"required":["customerId","invoiceId","reason","lines","requestKey"],"additionalProperties":false} as const;
