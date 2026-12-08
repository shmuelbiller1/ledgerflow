// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"returnUrl":S.p119,"refreshUrl":S.p119,"country":{"type":"string","pattern":"^[A-Za-z]{2}$"},"businessEmail":{"type":"string","maxLength":240,"format":"email","pattern":"^(?:[A-Za-z0-9_'+\\-]+\\.)*[A-Za-z0-9_'+\\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\\-]*\\.)+[A-Za-z]{2,}$"},"displayName":S.p114,"cashAccountId":S.p112,"revenueAccountId":S.p112,"feeAccountId":S.p112},"required":["returnUrl","refreshUrl"],"additionalProperties":false} as const;
