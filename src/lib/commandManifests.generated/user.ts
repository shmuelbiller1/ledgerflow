// @generated
import { I as c199 } from '../commandSchemas.generated/user_aikeyremove';
import { I as c200 } from '../commandSchemas.generated/user_aikeyset';
import { I as c201 } from '../commandSchemas.generated/user_preferences';
import { I as c202 } from '../commandSchemas.generated/user_provision';
import { S, P } from '../commandSchemas.generated/shared';

export const USER_COMMAND_MANIFEST = [
P({"name":"user.aikeyremove","area":"user","roles":S.p100,"scope":"person","risk":"normal","description":{"sentence":"Remove the AI provider key saved on your own account; do not use it to change anyone else's.","example":S.p1,"refusals":[{"code":"UNAUTHENTICATED","when":"Nobody is signed in.","next":"Sign in and try again."}]},inputSchema:c199}),
P({"name":"user.aikeyset","area":"user","roles":S.p100,"scope":"person","risk":"normal","description":{"sentence":"Save your own AI provider key so the assistant uses your account; do not use it to change a workspace setting.","example":{"apiKey":"AIza..."},"refusals":[{"code":"INVALID_INPUT","when":"The key is empty or not a string.","next":"Send the key as a non-empty string."}]},inputSchema:c200}),
P({"name":"user.preferences","area":"user","roles":S.p5,"scope":"person","risk":"normal","description":{"sentence":"Save the signed-in person’s own notice settings and report layouts on their profile; do not use it to change a workspace setting or someone else’s profile.","example":{"notificationPrefs":{"emailDigest":true,"digestHour":8}},"refusals":[{"code":"INVALID_INPUT","when":"Nothing was named, or a notice is not a scalar, a report layout has no scope, or a checklist step is not one of the five first-month steps.","next":"Send the notices, one report’s scope key and layout, or one of the five steps."},S.p220],"next":[{"command":"workspace.settings","label":"Change a setting the whole workspace shares"}]},inputSchema:c201}),
P({"name":"user.provision","area":"user","roles":S.p5,"scope":"person","risk":"normal","description":{"sentence":"Create the signed-in person’s own profile row if it is missing; do not use it to change a name, an email or a role — those are set elsewhere.","example":S.p1,"refusals":[{"code":"INVALID_INPUT","when":"The input carries any field.","next":"Send an empty object: the profile is built from the signed-in person."},S.p220],"next":[{"command":"workspace.create","label":"Open your first workspace"}]},inputSchema:c202}),
] as const;
