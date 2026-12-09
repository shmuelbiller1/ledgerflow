// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p117,"changes":{"minItems":1,"maxItems":500,"type":"array","items":{"type":"object","properties":{"id":S.p117,"bankAccountId":S.p117,"toAccountId":S.p117,"expectedUpdatedAt":S.p27},"required":["id","bankAccountId","toAccountId"],"additionalProperties":false}}},"required":["changes"],"additionalProperties":false} as const;
