/** What other areas and screens may use of fixed assets: browser-safe, reads and pure rules only. */
export { assetCandidates, isFixedAssetAccount, type AssetCandidate } from './domain/assetFromBill';
export { ASSET_REGISTER_HEADERS, assetRegisterRows } from './reads/assetRegisterExport';
export { assetRegisterReport, type AssetRegisterReport } from './reads/assetRegisterReport';
export { depreciationLedger, type DepreciationLedgerRow } from './reads/depreciationLedger';
export { assetRegisterAsOf, depreciationLedgerOver } from './reads/assetRegisterOver';
