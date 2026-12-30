/** What other areas and server code may use of fixed assets on the server side. */
export { assetRegisterAsOf, depreciationLedgerOver } from './server/assetRegisterService';
export { runAssetReminders } from './server/assetReminderService';
export { DepreciationError, runDepreciation } from './server/depreciationService';
export { depreciationToUndo } from './server/depreciationUndo';
export { DisposalError, disposeAsset, undoDisposal } from './server/assetDisposalService';
export { TransferError, transferAsset, undoTransfer } from './server/assetTransferService';
export { AssetCreateError, createAsset, type CreateAssetInput, type CreateAssetResult } from './server/assetCreateService';
export { InServiceError, placeInService, undoPlaceInService } from './server/placeInServiceService';
