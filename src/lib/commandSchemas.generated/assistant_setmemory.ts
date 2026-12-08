// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"enabled":S.p30,"compressAfterDays":{"anyOf":[{"type":"number","const":1},{"type":"number","const":7},{"type":"number","const":30}]},"budgetTokens":{"anyOf":[{"type":"number","const":8000},{"type":"number","const":16000},{"type":"number","const":32000}]}},"required":["enabled","compressAfterDays","budgetTokens"],"additionalProperties":false} as const;
