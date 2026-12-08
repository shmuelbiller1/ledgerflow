// @generated
import { commandRegistry } from './defaultRegistry';
import type { RegisteredCommandName } from '../../lib/commands.generated';
export const COMMAND_INPUT_SCHEMA_NAMES = Object.fromEntries(commandRegistry.list().map(({ name }) => [name, `CommandInput_${name.replace(/[^A-Za-z0-9]+/g, '_')}`])) as Readonly<Record<RegisteredCommandName, string>>;
