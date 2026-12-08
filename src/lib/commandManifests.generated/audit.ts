// @generated
import { I as c21 } from '../commandSchemas.generated/audit_deep';
import { S, P } from '../commandSchemas.generated/shared';

export const AUDIT_COMMAND_MANIFEST = [
P({"name":"audit.deep","area":"audit","roles":S.p78,"allowPlatformAdmin":true,"risk":"normal","description":{"sentence":"Queue a metered deep audit of receivables, customer concentration, inventory margins and valuation; use it for an asynchronous analysis, not to post an entry.","example":S.p1,"refusals":[{"code":"ROLE_REQUIRED","when":"The caller cannot write in the workspace.","next":"Ask a workspace writer to run it."},{"code":"PAYMENT_REQUIRED","when":"The developer API credit balance is exhausted.","next":"Restore the balance before queuing this metered job."},{"code":"QUOTA_EXCEEDED","when":"The developer API spending limit was reached.","next":"Ask an administrator to review the workspace budget for compute jobs."}]},inputSchema:c21}),
] as const;
