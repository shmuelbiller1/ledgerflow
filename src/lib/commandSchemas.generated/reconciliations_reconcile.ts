// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p115,"operations":{"minItems":1,"maxItems":250,"type":"array","items":{"type":"object","properties":{"id":S.p55,"type":{"type":"string","enum":["updateBankLine","updateTransaction","createTransaction"]},"data":S.p171},"required":["id","type"]}}},"required":["operations"],"additionalProperties":false} as const;
