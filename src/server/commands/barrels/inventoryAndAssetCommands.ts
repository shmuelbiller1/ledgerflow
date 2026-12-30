import type { AnyCommandDefinition } from '../types';
import { ASSET_COMMANDS, assetCostAdditionCommand, assetCreateCommand } from '../../../areas/assets/commands/assets';
import {
  inventoryAdjustCommand,
  inventoryCogsCommand,
  inventoryConsignmentMoveCommand,
  inventoryCountCommand,
  inventoryDeliverCommand,
  inventoryLandedCostCommand,
  inventoryLandedCostUndoCommand,
  inventoryReturnCommand,
  inventoryRevalueCommand,
  inventoryStockClosingCommand,
  inventoryStockPolicyCommand,
  inventoryTransferCommand,
  inventoryUndoDeliveryCommand,
} from '../../../areas/stock/commands/inventory';
import {
  inventoryCategoryRenameCommand,
  inventoryItemDeleteCommand,
  inventoryItemFieldCommand,
  inventoryItemSaveCommand,
} from '../../../areas/stock/commands/inventoryItems';

/** Inventory items, stock movements, landed cost, and fixed-asset lifecycle commands. */
export const INVENTORY_AND_ASSET_COMMANDS: readonly AnyCommandDefinition[] = [
  inventoryItemSaveCommand,
  inventoryItemFieldCommand,
  inventoryItemDeleteCommand,
  inventoryCategoryRenameCommand,
  inventoryCogsCommand,
  inventoryAdjustCommand,
  inventoryCountCommand,
  inventoryRevalueCommand,
  inventoryStockPolicyCommand,
  inventoryDeliverCommand,
  inventoryReturnCommand,
  inventoryUndoDeliveryCommand,
  inventoryTransferCommand,
  inventoryConsignmentMoveCommand,
  inventoryStockClosingCommand,
  inventoryLandedCostCommand,
  inventoryLandedCostUndoCommand,
  ...ASSET_COMMANDS,
  assetCostAdditionCommand,
  assetCreateCommand,
];
