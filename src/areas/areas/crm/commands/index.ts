/** All CRM commands: leads, deals, stages and the deal-to-document conversions. */
import { CRM_LEAD_COMMANDS } from './leads';
import { CRM_DEAL_COMMANDS } from './deals';
import { crmStagesCommand } from './stages';
import { CRM_CONVERT_COMMANDS } from './convert';

export const CRM_COMMANDS = [
  ...CRM_LEAD_COMMANDS,
  ...CRM_DEAL_COMMANDS,
  crmStagesCommand,
  ...CRM_CONVERT_COMMANDS,
] as const;

export { crmLeadCreateCommand, crmLeadUpdateCommand, crmLeadRemoveCommand } from './leads';
export { crmDealCreateCommand, crmDealUpdateCommand, crmDealStageCommand, crmDealRemoveCommand } from './deals';
export { crmStagesCommand } from './stages';
export { crmDealEstimateCommand, crmDealInvoiceCommand } from './convert';
