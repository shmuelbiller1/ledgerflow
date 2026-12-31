import { API_KEY_SCOPE_IDS, type ApiKeyScope } from '../../lib/apiScopes';
import { apiHubWords } from '../../locales/areas/api-hub';

const SCOPE_DETAILS: Record<ApiKeyScope, { label: string; desc: string }> = {
  'read:transactions': { get label() { return apiHubWords.t('apiHubShared.readTransactions'); }, get desc() { return apiHubWords.t('apiHubShared.allowsQueryingReadingFinancialLedger'); } },
  'write:transactions': { get label() { return apiHubWords.t('apiHubShared.writeTransactions'); }, get desc() { return apiHubWords.t('apiHubShared.allowsCreatingModifyingVoidingJournal'); } },
  'read:projects': { get label() { return apiHubWords.t('apiHubShared.readProjects'); }, get desc() { return apiHubWords.t('apiHubShared.allowsQueryingProjectCodesTags'); } },
  'write:projects': { get label() { return apiHubWords.t('apiHubShared.writeProjects'); }, get desc() { return apiHubWords.t('apiHubShared.allowsCreatingManagingProjectCodes'); } },
  'read:ledger': { get label() { return apiHubWords.t('apiHubShared.readChartAccounts'); }, get desc() { return apiHubWords.t('apiHubShared.allowsReadingAccountHierarchiesBalances'); } },
  'write:ledger': { get label() { return apiHubWords.t('apiHubShared.writeChartAccounts'); }, get desc() { return apiHubWords.t('apiHubShared.allowsCreatingStructuringAccountsLedger'); } },
  'read:workspaces': { get label() { return apiHubWords.t('apiHubShared.readWorkspaces'); }, get desc() { return apiHubWords.t('apiHubShared.allowsAccessingWorkspaceMetadataTax'); } },
  'write:customers': { get label() { return apiHubWords.t('apiHubShared.writeCustomers'); }, get desc() { return apiHubWords.t('apiHubShared.allowsCreatingUpdatingCustomerContact'); } },
  'write:vendors': { get label() { return apiHubWords.t('apiHubShared.writeVendors'); }, get desc() { return apiHubWords.t('apiHubShared.allowsCreatingUpdatingVendorContact'); } },
  'write:rules': { get label() { return apiHubWords.t('apiHubShared.writeAutomationRules'); }, get desc() { return apiHubWords.t('apiHubShared.allowsCreatingUpdatingWorkspaceAutomation'); } },
  'brain:analyze': { get label() { return apiHubWords.t('apiHubShared.brainAiAnalysis'); }, get desc() { return apiHubWords.t('apiHubShared.allowsCallingBayesianClassificationAi'); } },
};

export const AVAILABLE_SCOPES = API_KEY_SCOPE_IDS.map(id => ({ id, ...SCOPE_DETAILS[id] }));

export interface ApiLogEntry { id: string; timestamp: string; method: string; path: string; statusCode: number; latencyMs?: number; apiKeyUsed: string }

export interface PublicKeyRow { id: string; name: string; scopes: string[]; expiresAt: string; lastUsedAt: string | null; totalRequests: number; createdAt?: string }
