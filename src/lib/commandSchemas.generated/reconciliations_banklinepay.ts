// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p117,"id":S.p117,"bankAccountId":S.p55,"allocations":{"minItems":1,"maxItems":100,"type":"array","items":{"type":"object","properties":{"documentId":S.p55,"amountCents":S.p162},"required":["documentId","amountCents"]}}},"required":["id","allocations"],"additionalProperties":false} as const;
