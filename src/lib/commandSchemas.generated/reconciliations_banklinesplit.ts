// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p116,"id":S.p116,"bankAccountId":S.p55,"splits":{"minItems":1,"maxItems":50,"type":"array","items":{"type":"object","properties":{"accountId":S.p55,"amountCents":S.p161,"description":S.p70},"required":S.p49}}},"required":["id","splits"],"additionalProperties":false} as const;
