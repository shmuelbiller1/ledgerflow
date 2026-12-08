// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p55,"orderId":S.p55,"returnId":{"type":"string","pattern":"^ret_[a-z0-9]{8,40}$"},"date":S.p137,"lines":S.p290,"inventoryAccountId":S.p55,"cogsAccountId":S.p55,"note":S.p66},"required":["orderId","returnId","date","lines","inventoryAccountId","cogsAccountId"],"additionalProperties":false} as const;
