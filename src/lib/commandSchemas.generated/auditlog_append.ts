// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"action":{"type":"string","pattern":"^[A-Z][A-Z0-9_]{2,63}$"},"entityType":S.p108,"entityId":S.p69,"description":S.p70,"details":{"type":"object","propertyNames":S.p27,"additionalProperties":{"anyOf":[S.p70,S.p26,S.p30,S.p21]}}},"required":["action","entityType","entityId"],"additionalProperties":false} as const;
