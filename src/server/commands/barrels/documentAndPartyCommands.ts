import type { AnyCommandDefinition } from '../types';
import { documentRemoveCommand, documentSaveCommand } from '../attachments';
import { customerBalanceCommand, vendorBalanceCommand } from '../contactBalances';
import { customerCreateCommand, customerUpdateCommand, warrantyUpdateCommand } from '../customers';
import { DOCUMENT_ADJUSTMENT_COMMANDS } from '../documentAdjustments';
import { documentPostCommand } from '../documentPost';
import {
  billCreateCommand,
  billDeleteCommand,
  billUpdateCommand,
  creditNoteCreateCommand,
  creditNoteDeleteCommand,
  creditNoteUpdateCommand,
  invoiceCreateCommand,
  invoiceDeleteCommand,
  invoiceUpdateCommand,
  vendorCreditCreateCommand,
  vendorCreditDeleteCommand,
  vendorCreditUpdateCommand,
} from '../documents';
import { employeeCreateCommand, employeeUpdateCommand } from '../employees';
import { estimateConvertCommand, estimateDropshipCommand, estimateSaveCommand, estimateStatusCommand } from '../estimates';
import { numberingUpdateCommand } from '../numbering';
import { projectCreateCommand, projectDeleteCommand, projectRestoreCommand } from '../projects';
import { RMA_COMMANDS } from '../returns';
import { GOODS_RECEIVED_COMMANDS } from '../../../areas/purchases/commands/goodsReceived';
import { INVOICE_EMAIL_COMMANDS } from '../../../areas/sales/commands/invoiceEmail';
import { vendorCreateCommand, vendorUpdateCommand } from '../vendors';
import { CRM_COMMANDS } from '../../../areas/crm/commands';

/** Commercial documents, parties, employees, projects, estimates, and RMA commands. */
export const DOCUMENT_AND_PARTY_COMMANDS: readonly AnyCommandDefinition[] = [
  employeeCreateCommand,
  employeeUpdateCommand,
  estimateDropshipCommand,
  estimateSaveCommand,
  estimateStatusCommand,
  estimateConvertCommand,
  documentSaveCommand,
  documentRemoveCommand,
  documentPostCommand,
  numberingUpdateCommand,
  projectCreateCommand,
  projectDeleteCommand,
  projectRestoreCommand,
  customerCreateCommand,
  customerUpdateCommand,
  warrantyUpdateCommand,
  vendorCreateCommand,
  vendorUpdateCommand,
  customerBalanceCommand,
  vendorBalanceCommand,
  invoiceCreateCommand,
  billCreateCommand,
  creditNoteCreateCommand,
  vendorCreditCreateCommand,
  invoiceUpdateCommand,
  billUpdateCommand,
  creditNoteUpdateCommand,
  vendorCreditUpdateCommand,
  invoiceDeleteCommand,
  billDeleteCommand,
  creditNoteDeleteCommand,
  vendorCreditDeleteCommand,
  ...DOCUMENT_ADJUSTMENT_COMMANDS,
  ...RMA_COMMANDS,
  ...GOODS_RECEIVED_COMMANDS,
  ...INVOICE_EMAIL_COMMANDS,
  ...CRM_COMMANDS,
];
