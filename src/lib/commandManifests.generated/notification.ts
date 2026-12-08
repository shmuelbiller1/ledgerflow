// @generated
import { I as c116 } from '../commandSchemas.generated/notification_read';
import { S, P } from '../commandSchemas.generated/shared';

export const NOTIFICATION_COMMAND_MANIFEST = [
P({"name":"notification.read","area":"notification","roles":S.p5,"scope":"person","risk":"normal","description":{"sentence":"Mark some of your own notifications as read, so the list stops showing them as new; do not use it to delete one or to touch someone else’s.","example":{"ids":["note_1","note_2"]},"refusals":[{"code":"INVALID_INPUT","when":"No ids, or more than 200 at once.","next":"Send between one and two hundred notification ids."},{"code":"UNAUTHENTICATED","when":"The request has no signed-in person.","next":"Sign in and try again."}]},inputSchema:c116}),
] as const;
