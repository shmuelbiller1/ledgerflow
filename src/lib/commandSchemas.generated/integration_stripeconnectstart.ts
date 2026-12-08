// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"returnUrl":S.p120,"refreshUrl":S.p120,"country":{"type":"string","pattern":"^[A-Za-z]{2}$"},"businessEmail":{"type":"string","maxLength":240,"format":"email","pattern":"^(?:[A-Za-z0-9_'+\\-]+\\.)*[A-Za-z0-9_'+\\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\\-]*\\.)+[A-Za-z]{2,}$"},"displayName":S.p115,"cashAccountId":S.p113,"revenueAccountId":S.p113,"feeAccountId":S.p113},"required":["returnUrl","refreshUrl"],"additionalProperties":false} as const;
