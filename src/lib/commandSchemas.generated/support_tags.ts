// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"tags":{"maxItems":10,"type":"array","items":{"type":"string","minLength":1,"maxLength":30,"pattern":"^[\\p{L}\\p{N} _-]+$"}},"ticketId":S.p55},"required":["tags","ticketId"],"additionalProperties":false} as const;
