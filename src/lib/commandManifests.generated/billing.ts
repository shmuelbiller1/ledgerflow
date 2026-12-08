// @generated
import { I as c36 } from '../commandSchemas.generated/billing_recordcompute';
import { S, P } from '../commandSchemas.generated/shared';

export const BILLING_COMMAND_MANIFEST = [
P({"name":"billing.recordcompute","area":"billing","roles":S.p100,"allowPlatformAdmin":true,"risk":"normal","description":{"sentence":"Record usage for one already completed computation; do not use this to call an AI provider, change the plan, or post a ledger entry.","example":{"algorithmName":"LABEL_SUGGESTIONS","complexityFormat":"O(n)","weightScore":25,"executionTimeMs":80},"refusals":[{"code":"NOT_A_MEMBER","when":"The caller does not belong to the target workspace.","next":"Use a workspace you belong to."},{"code":"INVALID_INPUT","when":"The computation has no name or a usage number is malformed.","next":"Supply the computation name and measured weight and time."}]},inputSchema:c36}),
] as const;
