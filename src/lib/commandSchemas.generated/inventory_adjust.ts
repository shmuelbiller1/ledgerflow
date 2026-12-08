// @generated
import { S } from './shared';
export const I = {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"workspaceId":S.p55,"itemId":S.p55,"quantityChange":S.p26,"unitCostCents":S.p148,"inventoryAccountId":S.p55,"offsetAccountId":S.p55,"type":{"default":"adjustment","type":"string","enum":["purchase","opening","adjustment"]},"reason":S.p66,"date":S.p137,"locationId":S.p66},"required":["itemId","quantityChange","inventoryAccountId","offsetAccountId"],"additionalProperties":false} as const;
