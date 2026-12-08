// @generated
import { I as c187 } from '../commandSchemas.generated/tag_change';
import { S, P } from '../commandSchemas.generated/shared';

export const TAG_COMMAND_MANIFEST = [
P({"name":"tag.change","area":"tag","roles":S.p78,"risk":"normal","description":{"sentence":"Rename a tag across the workspace, merge it into an existing name, or remove it from every row; do not use it to change what a row is — only the label it carries.","example":{"from":"Travel","to":"Travel & meals"},"refusals":[{"code":"INVALID_INPUT","when":"The old name is blank, the new name is longer than 50 characters, or the body has an extra field.","next":"Send just `from` and `to` (null removes the tag)."},S.p201]},inputSchema:c187}),
] as const;
