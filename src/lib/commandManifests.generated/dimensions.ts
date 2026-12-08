// @generated
import { I as c52 } from '../commandSchemas.generated/dimensions_migrate';
import { S, P } from '../commandSchemas.generated/shared';

export const DIMENSIONS_COMMAND_MANIFEST = [
P({"name":"dimensions.migrate","area":"dimensions","roles":S.p78,"allowPlatformAdmin":true,"risk":"normal","description":{"sentence":"Rewrite the entries that name a dimension value as text so they name its dimension node instead; it is a one-way tidy-up of existing data and posts nothing.","example":{"workspaceId":"ws_123"},"refusals":[S.p254,{"code":"PERIOD_LOCKED","when":"An entry it would rewrite is dated in a closed period.","next":"Ask an owner to reopen the period, or reopen it and run the migration again."}]},inputSchema:c52}),
] as const;
