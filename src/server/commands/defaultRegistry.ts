import { ACCOUNTING_DOMAIN_COMMANDS } from './barrels/accountingCommands';
import { DOCUMENT_AND_PARTY_COMMANDS } from './barrels/documentAndPartyCommands';
import { INVENTORY_AND_ASSET_COMMANDS } from './barrels/inventoryAndAssetCommands';
import { WORKSPACE_AND_PLATFORM_COMMANDS } from './barrels/workspaceAndPlatformCommands';
import { extensionRegistry } from '../../extensions/loader';
import { ensureExtensionPostingBridge } from '../extensions/postingBridge';
import { CommandRegistry } from './registry';

const DOMAIN_COMMAND_BARRELS = [
  ACCOUNTING_DOMAIN_COMMANDS,
  DOCUMENT_AND_PARTY_COMMANDS,
  INVENTORY_AND_ASSET_COMMANDS,
  WORKSPACE_AND_PLATFORM_COMMANDS,
] as const;

/** Construct the built-in command set; tests and alternate server entry points get an isolated registry. */
export function createDefaultCommandRegistry(): CommandRegistry {
  ensureExtensionPostingBridge();
  const registry = new CommandRegistry();
  for (const barrel of DOMAIN_COMMAND_BARRELS) {
    for (const command of barrel) {
      registry.register(command);
    }
  }
  for (const extensionCommand of extensionRegistry.commands()) {
    registry.register(extensionCommand);
  }
  return registry;
}

/** The server's process-wide, read-mostly registry. */
export const commandRegistry = createDefaultCommandRegistry();
