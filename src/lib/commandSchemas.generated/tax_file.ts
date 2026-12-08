// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p115,"startDate":S.p136,"endDate":S.p136,"reference":S.p64,"registration":{"type":"string","maxLength":120,"pattern":"^[a-z_]+:[^:]{2,60}:[^:]{1,40}$"}},"required":["startDate","endDate"],"additionalProperties":false} as const;
