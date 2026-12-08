// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p115,"id":S.p115,"bankAccountId":S.p55,"allocations":{"minItems":1,"maxItems":100,"type":"array","items":{"type":"object","properties":{"documentId":S.p55,"amountCents":S.p159},"required":["documentId","amountCents"]}}},"required":["id","allocations"],"additionalProperties":false} as const;
