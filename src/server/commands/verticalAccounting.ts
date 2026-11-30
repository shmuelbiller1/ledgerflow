/**
 * Backward-compatible re-export shim.
 * ASC 842 lease capitalization and ASC 606 revenue recognition live in
 * `src/extensions/verticalAccounting/` (EXT-1, Issue #1073 §5).
 */
export {
  leaseCapitalizeCommand,
  leaseCapitalizeInput,
  leaseCapitalizeSpec,
  leaseRevenueRecognizeSpec,
  revenueRecognizeCommand,
  revenueRecognizeInput,
  VERTICAL_ACCOUNTING_COMMANDS,
  type LeaseCapitalizeInput,
} from '../../extensions/verticalAccounting';
