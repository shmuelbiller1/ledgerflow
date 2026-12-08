// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p116,"customerId":S.p116,"invoiceId":S.p116,"reason":S.p75,"lines":{"minItems":1,"maxItems":200,"type":"array","items":{"type":"object","properties":{"invoiceLineId":S.p116,"quantity":S.p86},"required":["invoiceLineId","quantity"],"additionalProperties":false}},"requestKey":S.p136},"required":["customerId","invoiceId","reason","lines","requestKey"],"additionalProperties":false} as const;
