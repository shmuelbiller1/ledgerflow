// @generated
import { I as c18 } from '../commandSchemas.generated/assistant_forgetmemory';
import { I as c19 } from '../commandSchemas.generated/assistant_forgetremembered';
import { I as c20 } from '../commandSchemas.generated/assistant_setmemory';
import { S, P } from '../commandSchemas.generated/shared';

export const ASSISTANT_COMMAND_MANIFEST = [
P({"name":"assistant.forgetmemory","area":"assistant","roles":S.p100,"risk":"normal","description":{"sentence":"Delete every Flo message saved for you in this workspace; it does not touch other people’s memory or any book data.","example":S.p1,"refusals":[S.p230]},inputSchema:c18}),
P({"name":"assistant.forgetremembered","area":"assistant","roles":S.p78,"risk":"normal","description":{"sentence":"Forget a choice the assistant remembered for these books (one payee and field), or all of them; do not use it to change a posted record.","example":{"command":"bill.create","subject":"payee:ocean supplies","field":"accountId"},"refusals":[{"code":"INVALID_INPUT","when":"Only some of command, subject and field were given.","next":"Give all three to forget one choice, or none to forget everything."},{"code":"ROLE_REQUIRED","when":"The caller cannot change these books.","next":"Ask an owner, accountant or bookkeeper."}]},inputSchema:c19}),
P({"name":"assistant.setmemory","area":"assistant","roles":S.p100,"risk":"normal","description":{"sentence":"Turn Flo’s memory of your own conversations in this workspace on or off and choose when old messages are shortened; it never changes book data.","example":{"enabled":true,"compressAfterDays":1,"budgetTokens":16000},"refusals":[{"code":"INVALID_INPUT","when":"A choice is not one of 1/7/30 days or 8000/16000/32000 tokens.","next":"Pick one of the listed choices."},S.p230]},inputSchema:c20}),
] as const;
