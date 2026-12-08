// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p115,"changes":{"minItems":1,"maxItems":500,"type":"array","items":{"type":"object","properties":{"id":S.p115,"bankAccountId":S.p115,"toAccountId":S.p115,"expectedUpdatedAt":S.p27},"required":["id","bankAccountId","toAccountId"],"additionalProperties":false}}},"required":["changes"],"additionalProperties":false} as const;
