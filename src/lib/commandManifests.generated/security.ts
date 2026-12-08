// @generated
import { I as c174 } from '../commandSchemas.generated/security_twoperson';
import { I as c175 } from '../commandSchemas.generated/security_twostep';
import { S, P } from '../commandSchemas.generated/shared';

export const SECURITY_COMMAND_MANIFEST = [
P({"name":"security.twoperson","area":"security","roles":S.p5,"allowPlatformAdmin":true,"risk":"high","description":{"sentence":"Turn the two-person rule on or off, so that whoever prepares a payment or pay run cannot also approve it; do not use it to approve one — that is the approve command.","example":{"on":true},"refusals":[{"code":"FORBIDDEN","when":"The caller is not an owner.","next":"Ask a workspace owner."}]},inputSchema:c174}),
P({"name":"security.twostep","area":"security","roles":S.p5,"allowPlatformAdmin":true,"risk":"high","description":{"sentence":"Require (or stop requiring) two-step login for everyone in the workspace; do not use it to turn on your own second factor — that is your account settings.","example":S.p25,"refusals":[{"code":"FORBIDDEN","when":"The caller is not an owner, or has not confirmed two-step login themselves.","next":"Ask an owner who signs in with two steps."}]},inputSchema:c175}),
] as const;
