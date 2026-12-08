// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"deletionGraceDays":S.p104,"emailLogDays":{"anyOf":[{"type":"number","const":0},{"type":"integer","minimum":90,"maximum":3650}]},"errorLogDays":S.p104,"legalHold":S.p30},"required":["deletionGraceDays","emailLogDays","errorLogDays","legalHold"],"additionalProperties":false} as const;
