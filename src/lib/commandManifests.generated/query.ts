// @generated
import { I as c147 } from '../commandSchemas.generated/query_ask';
import { I as c148 } from '../commandSchemas.generated/query_close';
import { I as c149 } from '../commandSchemas.generated/query_reply';
import { S, P } from '../commandSchemas.generated/shared';

export const QUERY_COMMAND_MANIFEST = [
P({"name":"query.ask","area":"query","roles":S.p99,"risk":"normal","description":{"sentence":"Ask a client or an accountant about one entry in the books; do not use it to change the entry — the answer is what changes it.","example":{"transactionId":"tx_123","question":"What was this charge for?"},"refusals":[{"code":"INVALID_INPUT","when":"The question is shorter than three characters or longer than the limit.","next":"Write the question in a sentence or two."},{"code":"FORBIDDEN","when":"The caller is a viewer (viewers answer, they do not ask).","next":"Ask an owner, accountant or bookkeeper to put the question."},{"code":"CONFLICT","when":"The entry already has the most open questions it may have.","next":"Close one of them first."}]},inputSchema:c147}),
P({"name":"query.close","area":"query","roles":S.p99,"risk":"normal","description":{"sentence":"Close a question about an entry once it is answered; do not use it to delete the conversation — it stays in the record.","example":{"queryId":"cq_123"},"refusals":[{"code":"FORBIDDEN","when":"The caller neither asked it nor is an owner or an accountant.","next":"Ask the person who asked, or an owner, to close it."},S.p216]},inputSchema:c148}),
P({"name":"query.reply","area":"query","roles":S.p99,"risk":"normal","description":{"sentence":"Answer a question about an entry, or follow it up; do not use it to close the conversation — that is query.close.","example":{"queryId":"cq_123","text":"That was the bank fee for the wire."},"refusals":[{"code":"INVALID_INPUT","when":"The answer is empty or longer than the limit.","next":"Write the answer in a sentence or two."},{"code":"CONFLICT","when":"The question is closed, or the conversation has as many messages as it may have.","next":"Close it and ask again if it matters."},S.p216]},inputSchema:c149}),
] as const;
