// @generated
import { I as c22 } from '../commandSchemas.generated/auditlog_append';
import { S, P } from '../commandSchemas.generated/shared';

export const AUDITLOG_COMMAND_MANIFEST = [
P({"name":"auditlog.append","area":"auditlog","roles":S.p78,"risk":"normal","description":{"sentence":"Add one hash-chained line to the workspace audit trail, stamped with the caller and the server clock; do not use it to write books — a posting is its own command and writes its own line.","example":{"action":"UPDATE_TRANSACTION","entityType":"transaction","entityId":"tx-1","description":"Changed the category"},"refusals":[{"code":"INVALID_INPUT","when":"The action is not upper case letters, digits and underscores, or the details are nested or more than 40 fields.","next":"Send a flat record of strings, numbers, booleans or nulls."},{"code":"ROLE_REQUIRED","when":"The caller is a viewer.","next":"A viewer can read the trail but has no change of their own to note."},{"code":"UNAVAILABLE","when":"The audit trail is not writable in this environment.","next":"Retry once; if it stays unavailable the change itself should be treated as failed."}]},inputSchema:c22}),
] as const;
