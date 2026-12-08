// @generated
import { I as c145 } from '../commandSchemas.generated/presence_beat';
import { I as c146 } from '../commandSchemas.generated/presence_leave';
import { S, P } from '../commandSchemas.generated/shared';

export const PRESENCE_COMMAND_MANIFEST = [
P({"name":"presence.beat","area":"presence","roles":S.p100,"risk":"normal","description":{"sentence":"Say that this person is still looking at this workspace, so the collaborator list can show them; do not use it to mark anyone else present — the row is always the caller’s own.","example":{"name":"Dana","color":"#3366ff"},"refusals":[{"code":"INVALID_INPUT","when":"There is no display name.","next":"Send the name the presence list should show."},S.p233]},inputSchema:c145}),
P({"name":"presence.leave","area":"presence","roles":S.p100,"risk":"normal","description":{"sentence":"Take this person out of the collaborator list; do not use it to remove anyone else — the row deleted is always the caller’s own.","example":S.p1,"refusals":[S.p233],"next":[{"command":"presence.beat","label":"Come back into the list"}]},inputSchema:c146}),
] as const;
