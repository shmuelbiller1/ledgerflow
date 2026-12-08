// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p55,"inventoryAccountId":S.p55,"offsetAccountId":S.p55,"reason":S.p66,"date":S.p137,"locationId":S.p66,"counts":{"minItems":1,"maxItems":2000,"type":"array","items":{"type":"object","properties":{"itemId":S.p55,"counted":S.p53},"required":["itemId","counted"],"additionalProperties":false}}},"required":["inventoryAccountId","offsetAccountId","counts"],"additionalProperties":false} as const;
