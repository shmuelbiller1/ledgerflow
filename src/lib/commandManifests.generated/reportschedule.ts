// @generated
import { I as c160 } from '../commandSchemas.generated/reportschedule_preview';
import { I as c161 } from '../commandSchemas.generated/reportschedule_send';
import { S, P } from '../commandSchemas.generated/shared';

export const REPORTSCHEDULE_COMMAND_MANIFEST = [
P({"name":"reportschedule.preview","area":"reportschedule","roles":S.p39,"risk":"normal","description":{"sentence":"Show the report email a schedule would send, before it is saved; nothing is sent.","example":{"report":"pl","frequency":"monthly"},"refusals":[S.p208]},inputSchema:c160}),
P({"name":"reportschedule.send","area":"reportschedule","roles":S.p39,"risk":"normal","description":{"sentence":"Send a scheduled report now, in addition to its own time; do not use it to re-send one that already went — check the schedule first.","example":{"scheduleId":"sched_1"},"refusals":[{"code":"NOT_FOUND","when":"No schedule with that id in this workspace.","next":"Reload the schedules."},S.p208]},inputSchema:c161}),
] as const;
