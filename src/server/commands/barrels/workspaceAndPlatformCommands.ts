import type { AnyCommandDefinition } from '../types';
import { importArchiveCommand } from '../../services/accountArchiveService';
import { forgetRememberedCommand, makeRuleCommand } from '../../services/rememberedDecisions';
import { accountMakeRecoveryCodesCommand, accountSetNotificationEmailCommand, accountUseRecoveryCodeCommand } from '../account';
import { alertSettingsUpdateCommand } from '../alerts';
import {
  apiKeyProvisionCommand,
  apiKeyRenameCommand,
  apiKeyRevokeCommand,
  apiKeyRevokePersonalCommand,
  userAiKeyRemoveCommand,
  userAiKeySetCommand,
} from '../apiKeys';
import { auditAppendCommand } from '../audit';
import {
  autoRuleCreateCommand,
  autoRuleDeleteCommand,
  autoRuleGroupCommand,
  autoRuleRecordHitsCommand,
  autoRuleUpdateCommand,
} from '../autoRules';
import { bankReconnectCommand } from '../../../areas/banking/commands/bankFeeds';
import { billingRecordComputeCommand } from '../billingCompute';
import { userProvisionCommand, workspaceCreateCommand } from '../bootstrap';
import { workspaceBudgetControlCommand } from '../budgetControl';
import { workspaceBudgetEditorsCommand } from '../budgetEditors';
import { workspaceCorrectCurrencyCommand } from '../correctCurrency';
import { workspaceMoveCurrencyCommand, workspaceReopenMovedCommand } from '../moveCurrency';
import { workspaceAutomationStopCommand } from '../automationStop';
import { workspaceScheduledWorkCommand } from '../scheduledWork';
import { SELLER_BILLING_COMMANDS } from '../sellerBilling';
import { CLIENT_QUERY_COMMANDS } from '../clientQueries';
import { dimensionAxesCommand, dimensionNodeCommand, dimensionNodesCommand, dimensionNodesMigrateCommand } from '../dimensions';
import { entryLinkCreateCommand, entryLinkRemoveCommand } from '../entryLinks';
import { deleteChatCommand, forgetMemoryCommand, renameChatCommand, setMemoryCommand } from '../floMemory';
import {
  groupCreateCommand,
  groupDeleteCommand,
  groupClosePeriodCommand,
  groupCloseStatusCommand,
  groupKeepRatesCommand,
  groupSetLineMergesCommand,
  groupShareCommand,
  groupUnshareCommand,
  groupUpdateCommand,
} from '../groups';
import { importMapRestoreCommand, importMapSaveCommand } from '../importMaps';
import { inviteAcceptCommand } from '../invites';
import { notificationsReadCommand } from '../notifications';
import { recordDeleteCommand, recordSaveCommand } from '../plainRecords';
import { presenceBeatCommand, presenceLeaveCommand } from '../presence';
import { recordFieldsCommand } from '../records';
import { ruleRecordAloneCommand } from '../ruleRecording';
import { autoRuleLearnCommand, autoRuleResetCommand } from '../rulePatterns';
import {
  allocationRulesSaveCommand,
  approvalDelegateSaveCommand,
  customerGroupsChangeCommand,
  paymentTypesChangeCommand,
  priceListsSaveCommand,
  roleDashboardSaveCommand,
  salesRepsSaveCommand,
  taxProfilesSaveCommand,
} from '../savedLists';
import { factSourcesSaveCommand } from '../factSources';
import { entityProfilesSaveCommand } from '../entityProfiles';
import { stageDefineCommand, stageMoveCommand } from '../stages';
import { supportMessageCommand, supportStatusCommand, supportTicketCommand } from '../support';
import { supportPlatformStatusCommand, supportThreadReplyCommand, supportTicketTagsCommand } from '../supportThreads';
import { taskCreateCommand, taskRemoveCommand, taskStatusCommand } from '../../../areas/work/commands/tasks';
import {
  timeInvoiceCommand,
  timeLogCommand,
  timeMoveCommand,
  timeRatesCommand,
  timeRemoveCommand,
  timeUpdateCommand,
} from '../../../areas/work/commands/time';
import { userPreferencesCommand } from '../userPreferences';
import { watchCreateCommand, watchRemoveCommand } from '../watches';
import { webhookCommands } from '../webhooks';
import { integrationCommands } from '../integrations';
import {
  workspaceApplyTemplateCommand,
  workspaceImportRecordsCommand,
  workspaceInviteCommand,
  workspaceSaveTemplateCommand,
  workspaceScheduleDeletionCommand,
  workspaceUndoImportCommand,
  workspaceUpdateRoleCommand,
} from '../workspaceAdmin';
import { WORKSPACE_API_COMMANDS } from '../workspaceApi';
import { WORKSPACE_HOUSEKEEPING_COMMANDS } from '../workspaceHousekeeping';
import { VENDOR_PORTAL_COMMANDS } from '../vendorPortal';
import { VENDOR_UPLOAD_COMMANDS } from '../vendorUploads';
import { workspaceInviteRevokeCommand } from '../workspaceInvites';
import { workspaceCancelDeletionCommand } from '../workspaceLifecycle';
import {
  workspaceModulesCommand,
  workspaceNextNumberCommand,
  workspaceOpeningBalancesCommand,
  workspaceRetentionCommand,
  workspaceSetupCompleteCommand,
  workspaceStandardCostingCommand,
} from '../workspaceSettings';
import { workspaceSettingsCommand } from '../workspaceSettingsPanel';
import { setupPlanCommand } from '../../../areas/setup/server/setupPlanCommand';
import { setupPlanAnswersCommand } from '../../../areas/setup/server/setupPlanAnswersCommand';

/** Workspace administration, collaboration, API keys, dimensions, assistant memory, and housekeeping commands. */
export const WORKSPACE_AND_PLATFORM_COMMANDS: readonly AnyCommandDefinition[] = [
  alertSettingsUpdateCommand,
  importMapSaveCommand,
  importMapRestoreCommand,
  userProvisionCommand,
  userPreferencesCommand,
  workspaceCreateCommand,
  dimensionNodesCommand,
  dimensionNodesMigrateCommand,
  dimensionNodeCommand,
  dimensionAxesCommand,
  workspaceBudgetControlCommand,
  workspaceBudgetEditorsCommand,
  workspaceCorrectCurrencyCommand,
  workspaceMoveCurrencyCommand,
  workspaceReopenMovedCommand,
  workspaceScheduledWorkCommand,
  workspaceAutomationStopCommand,
  workspaceModulesCommand,
  bankReconnectCommand,
  autoRuleResetCommand,
  autoRuleCreateCommand,
  autoRuleUpdateCommand,
  autoRuleDeleteCommand,
  autoRuleGroupCommand,
  autoRuleLearnCommand,
  autoRuleRecordHitsCommand,
  ruleRecordAloneCommand,
  notificationsReadCommand,
  supportTicketCommand,
  supportMessageCommand,
  supportStatusCommand,
  supportThreadReplyCommand,
  supportPlatformStatusCommand,
  supportTicketTagsCommand,
  billingRecordComputeCommand,
  inviteAcceptCommand,
  auditAppendCommand,
  recordFieldsCommand,
  recordSaveCommand,
  recordDeleteCommand,
  presenceBeatCommand,
  presenceLeaveCommand,
  workspaceSettingsCommand,
  workspaceNextNumberCommand,
  workspaceOpeningBalancesCommand,
  workspaceRetentionCommand,
  workspaceSetupCompleteCommand,
  setupPlanCommand,
  setupPlanAnswersCommand,
  workspaceStandardCostingCommand,
  workspaceInviteRevokeCommand,
  workspaceCancelDeletionCommand,
  entryLinkCreateCommand,
  entryLinkRemoveCommand,
  stageDefineCommand,
  stageMoveCommand,
  taskCreateCommand,
  taskRemoveCommand,
  taskStatusCommand,
  timeInvoiceCommand,
  timeLogCommand,
  timeMoveCommand,
  timeRatesCommand,
  timeRemoveCommand,
  timeUpdateCommand,
  watchCreateCommand,
  watchRemoveCommand,
  accountMakeRecoveryCodesCommand,
  accountSetNotificationEmailCommand,
  accountUseRecoveryCodeCommand,
  groupCreateCommand,
  groupUpdateCommand,
  groupDeleteCommand,
  groupShareCommand,
  groupUnshareCommand,
  groupSetLineMergesCommand,
  groupKeepRatesCommand,
  groupCloseStatusCommand,
  groupClosePeriodCommand,
  workspaceApplyTemplateCommand,
  workspaceSaveTemplateCommand,
  workspaceImportRecordsCommand,
  workspaceUndoImportCommand,
  workspaceUpdateRoleCommand,
  forgetRememberedCommand,
  makeRuleCommand,
  setMemoryCommand,
  forgetMemoryCommand,
  renameChatCommand,
  deleteChatCommand,
  importArchiveCommand,
  workspaceInviteCommand,
  workspaceScheduleDeletionCommand,
  apiKeyProvisionCommand,
  apiKeyRenameCommand,
  apiKeyRevokeCommand,
  apiKeyRevokePersonalCommand,
  userAiKeySetCommand,
  userAiKeyRemoveCommand,
  allocationRulesSaveCommand,
  priceListsSaveCommand,
  salesRepsSaveCommand,
  taxProfilesSaveCommand,
  factSourcesSaveCommand,
  entityProfilesSaveCommand,
  roleDashboardSaveCommand,
  approvalDelegateSaveCommand,
  paymentTypesChangeCommand,
  customerGroupsChangeCommand,
  ...CLIENT_QUERY_COMMANDS,
  ...WORKSPACE_HOUSEKEEPING_COMMANDS,
  ...VENDOR_PORTAL_COMMANDS,
  ...VENDOR_UPLOAD_COMMANDS,
  ...WORKSPACE_API_COMMANDS,
  ...SELLER_BILLING_COMMANDS,
  ...webhookCommands,
  ...integrationCommands,
];
