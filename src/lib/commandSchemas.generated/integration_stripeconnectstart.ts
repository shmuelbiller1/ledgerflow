// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"returnUrl":S.p121,"refreshUrl":S.p121,"country":{"type":"string","pattern":"^[A-Za-z]{2}$"},"businessEmail":{"type":"string","maxLength":240,"format":"email","pattern":"^(?:[A-Za-z0-9_'+\\-]+\\.)*[A-Za-z0-9_'+\\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\\-]*\\.)+[A-Za-z]{2,}$"},"displayName":S.p116,"cashAccountId":S.p114,"revenueAccountId":S.p114,"feeAccountId":S.p114},"required":["returnUrl","refreshUrl"],"additionalProperties":false} as const;
