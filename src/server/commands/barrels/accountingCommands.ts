import type { AnyCommandDefinition } from '../types';
import { budgetDeleteCommand, budgetSaveCommand } from '../budgets';
import { chartAccountCreateCommand, chartAccountDeleteCommand, chartAccountRegisterCommand, chartAccountUpdateCommand } from '../chartAccounts';
import { consolidationVerifyCommand } from '../consolidation';
import { deepAuditCommand } from '../deepAudit';
import { journalCreateCommand } from '../ledger';
import { ledgerBulkCommand } from '../ledgerBulk';
import { journalIntercompanyCommand } from '../journalIntercompany';
import { journalDeleteCommand, journalEditCommand } from '../journalEdit';
import { journalReverseCommand } from '../journalReverse';
import { loanPaymentCommand } from '../loans';
import {
  paymentApplyCommand,
  paymentCreditApplyCommand,
  paymentCreditRefundCommand,
  paymentCreditsAutoApplyCommand,
  paymentDepositCommand,
  paymentReceiveCommand,
  paymentVoidCommand,
} from '../payments';
import { PAYROLL_COMMANDS } from '../payroll';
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
} from '../periods';
import {
  bankLinePayCommand,
  bankLineSplitCommand,
  bankRulesRerunCommand,
  clearEntriesCommand,
  completeReconciliationCommand,
  reconcileCommand,
  updateBankLineCommand,
} from '../reconciliations';
import { TAX_COMMANDS } from '../tagAndTax';
import { TRANSACTION_COMMANDS } from '../transactions';
import { TRANSACTION_HOUSEKEEPING_COMMANDS } from '../transactionHousekeeping';
import { VERTICAL_ACCOUNTING_COMMANDS } from '../verticalAccounting';

/** Core ledger, payment, period, reconciliation, payroll, tax, and vertical-accounting commands. */
export const ACCOUNTING_DOMAIN_COMMANDS: readonly AnyCommandDefinition[] = [
  chartAccountCreateCommand,
  chartAccountRegisterCommand,
  chartAccountDeleteCommand,
  chartAccountUpdateCommand,
  budgetSaveCommand,
  budgetDeleteCommand,
  consolidationVerifyCommand,
  deepAuditCommand,
  loanPaymentCommand,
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
  reconcileCommand,
  clearEntriesCommand,
  updateBankLineCommand,
  completeReconciliationCommand,
  bankLinePayCommand,
  bankLineSplitCommand,
  bankRulesRerunCommand,
  ...PAYROLL_COMMANDS,
  ...TRANSACTION_COMMANDS,
  ...TAX_COMMANDS,
  ...VERTICAL_ACCOUNTING_COMMANDS,
  ...TRANSACTION_HOUSEKEEPING_COMMANDS,
];
