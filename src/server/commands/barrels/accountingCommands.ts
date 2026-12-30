import type { AnyCommandDefinition } from '../types';
import { budgetDeleteCommand, budgetSaveCommand } from '../budgets';
import { chartAccountCreateCommand, chartAccountDeleteCommand, chartAccountRegisterCommand, chartAccountUpdateCommand } from '../chartAccounts';
import { consolidationPostEliminationsCommand, consolidationVerifyCommand } from '../consolidation';
import { worldPostEliminationsCommand } from '../worldEliminations';
import { deepAuditCommand } from '../deepAudit';
import { journalCreateCommand } from '../ledger';
import { ledgerBulkCommand } from '../ledgerBulk';
import { journalIntercompanyCommand } from '../journalIntercompany';
import { journalDeleteCommand, journalEditCommand } from '../journalEdit';
import { journalReverseCommand } from '../journalReverse';
import {
  paymentApplyCommand,
  paymentCreditApplyCommand,
  paymentCreditRefundCommand,
  paymentCreditsAutoApplyCommand,
  paymentDepositCommand,
  paymentReceiveCommand,
  paymentVoidCommand,
} from '../payments';
import { PAYROLL_COMMANDS } from '../../../areas/payroll/commands/payroll';
import {
  periodBalancesRebuildCommand,
  periodCloseCommand,
  periodCloseStepsCommand,
  periodDepreciationCommand,
  periodFxRevaluationCommand,
  periodFxRevaluationUndoCommand,
  periodRelockCommand,
  periodReopenCommand,
  periodSignOffCommand,
  periodUnlockCommand,
  periodYearCloseCommand,
  periodYearEndCloseCommand,
  periodYearEndReopenCommand,
} from '../periods';
import {
  bankLinePayCommand,
  bankLineDepositCommand,
  bankLineSplitCommand,
  bankRulesRerunCommand,
  clearEntriesCommand,
  completeReconciliationCommand,
  reconcileCommand,
  updateBankLineCommand,
} from '../../../areas/banking/commands/reconciliations';
import { TAX_COMMANDS } from '../../../areas/tax/commands/tagAndTax';
import { TRANSACTION_COMMANDS } from '../transactions';
import { TRANSACTION_HOUSEKEEPING_COMMANDS } from '../transactionHousekeeping';

/** Core ledger, payment, period, reconciliation, payroll, and tax commands (vertical packs register via EXT-1). */
export const ACCOUNTING_DOMAIN_COMMANDS: readonly AnyCommandDefinition[] = [
  chartAccountCreateCommand,
  chartAccountRegisterCommand,
  chartAccountDeleteCommand,
  chartAccountUpdateCommand,
  budgetSaveCommand,
  budgetDeleteCommand,
  consolidationVerifyCommand,
  consolidationPostEliminationsCommand,
  worldPostEliminationsCommand,
  deepAuditCommand,
  journalCreateCommand,
  ledgerBulkCommand,
  journalIntercompanyCommand,
  journalReverseCommand,
  journalEditCommand,
  journalDeleteCommand,
  paymentReceiveCommand,
  paymentCreditApplyCommand,
  paymentCreditRefundCommand,
  paymentCreditsAutoApplyCommand,
  paymentDepositCommand,
  paymentApplyCommand,
  paymentVoidCommand,
  periodCloseCommand,
  periodDepreciationCommand,
  periodReopenCommand,
  periodUnlockCommand,
  periodRelockCommand,
  periodSignOffCommand,
  periodCloseStepsCommand,
  periodBalancesRebuildCommand,
  periodFxRevaluationCommand,
  periodFxRevaluationUndoCommand,
  periodYearCloseCommand,
  periodYearEndCloseCommand,
  periodYearEndReopenCommand,
  reconcileCommand,
  clearEntriesCommand,
  updateBankLineCommand,
  completeReconciliationCommand,
  bankLinePayCommand,
  bankLineDepositCommand,
  bankLineSplitCommand,
  bankRulesRerunCommand,
  ...PAYROLL_COMMANDS,
  ...TRANSACTION_COMMANDS,
  ...TAX_COMMANDS,
  ...TRANSACTION_HOUSEKEEPING_COMMANDS,
];
