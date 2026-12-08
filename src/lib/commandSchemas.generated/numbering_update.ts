// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"prefix":{"type":"string","maxLength":20,"pattern":"^[\\p{L}\\p{N} _\\-/.#]*$"},"nextNumber":{"type":"integer","minimum":1,"maximum":999999999},"padding":{"type":"integer","minimum":1,"maximum":10},"entityId":S.p176,"language":S.p82,"type":S.p190},"required":["prefix","nextNumber","padding","type"],"additionalProperties":false} as const;
