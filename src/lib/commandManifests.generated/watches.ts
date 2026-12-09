// @generated
import { I as c210 } from '../commandSchemas.generated/watches_create';
import { I as c211 } from '../commandSchemas.generated/watches_remove';
import { S, P } from '../commandSchemas.generated/shared';

export const WATCHES_COMMAND_MANIFEST = [
P({"name":"watches.create","area":"watches","roles":S.p100,"risk":"normal","description":{"sentence":"Watch an invoice, bill, ledger entry, account, or item for later change notices; do not use this to edit the record.","example":{"record":S.p155},"refusals":[{"code":"INVALID_INPUT","when":"The selected record reference or label is malformed.","next":"Provide a supported record type, its id, and a display label."},{"code":"NOT_FOUND","when":"The record is not in this workspace.","next":"Reload the workspace and select an existing record."},{"code":"ROLE_REQUIRED","when":"The caller is not a member of the workspace.","next":"Ask a workspace owner to add you before watching records."},{"code":"NOT_A_MEMBER","when":"The command runner cannot verify the caller as a workspace member.","next":"Ask a workspace owner to add you, then reload the workspace."},{"code":"CONFLICT","when":"The caller is already watching the maximum number of records.","next":"Stop watching an older record first."}]},inputSchema:c210}),
P({"name":"watches.remove","area":"watches","roles":S.p100,"risk":"normal","description":{"sentence":"Stop receiving change notices for a record you watch; do not use this to delete the record itself.","example":{"watchId":"watch_123"},"refusals":[{"code":"NOT_FOUND","when":"The watch is not yours or no longer exists.","next":"Reload your watch list and choose one of your active watches."}]},inputSchema:c211}),
] as const;
