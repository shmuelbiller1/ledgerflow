// @generated
import { I as c195 } from '../commandSchemas.generated/transaction_reset';
import { S, P } from '../commandSchemas.generated/shared';

export const TRANSACTION_COMMAND_MANIFEST = [
P({"name":"transaction.reset","area":"transaction","roles":S.p5,"allowPlatformAdmin":true,"risk":"high","description":{"sentence":"Empty a workspace that holds only demo data, so its sample books can be loaded again; do not use it to clear real books — delete the workspace instead, which keeps it for 30 days first.","example":{"workspaceId":"ws_123","confirmReset":true},"refusals":[{"code":"CONFLICT","when":"The workspace does not hold demo data, so its books are real.","next":"Delete the workspace instead (Settings → Security); it is kept for 30 days first."},{"code":"ROLE_REQUIRED","when":"The caller is not the workspace owner.","next":"Ask the workspace owner."},{"code":"INVALID_INPUT","when":"confirmReset was not sent as true.","next":"Send confirmReset: true to say the deletion is intended."}]},inputSchema:c195}),
] as const;
