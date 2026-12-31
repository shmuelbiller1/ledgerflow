/**
 * The name of a command's input in the public API description: `account.merge` is `CommandInput_account_merge`. Worked out
 * here, because a generated table of all of them put 15.6 KB in the server for nothing.
 */
export const commandInputSchemaName = (command: string): string => `CommandInput_${command.replace(/[^A-Za-z0-9]+/g, '_')}`;
