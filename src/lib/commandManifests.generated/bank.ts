// @generated
import { I as c30 } from '../commandSchemas.generated/bank_reconnect';
import { S, P } from '../commandSchemas.generated/shared';

export const BANK_COMMAND_MANIFEST = [
P({"name":"bank.reconnect","area":"bank","roles":S.p78,"risk":"normal","description":{"sentence":"Mark an existing connection active after signing in again through Plaid; this does not connect a new bank, store another token or sync any transactions.","example":{"bankId":"bank_1"},"refusals":[{"code":"NOT_FOUND","when":"The connection is missing or not in this workspace.","next":"Reload the workspace’s bank connections."},{"code":"PERSON_ONLY","when":"An API key tries to reconnect a feed.","next":"Sign in and finish the connection update through Plaid."}]},inputSchema:c30}),
] as const;
