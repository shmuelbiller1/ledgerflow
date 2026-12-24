import { baseAbsoluteTotal } from '../lib/txFilters';
import { minorToMajor, openBooksCurrency } from '../lib/currencyMinorUnits';
import type { ParsedReceiptData } from '../lib/receiptIngestion';
import type { ResolvedEntry } from '../lib/intentResolver';
import type { AutoRule, DashboardSchema } from '../types';
export interface GeneratedBlueprint { name: string; description: string; industry?: string; strategicAdvice?: string[]; chartOfAccounts: Partial<ChartAccount>[]; dashboardSchema: Partial<DashboardSchema> }
interface AIProcessResponses { 'parse-business-blueprint': GeneratedBlueprint; 'build-auto-rule': Partial<AutoRule> & { rule?: Partial<AutoRule> } }
import { Transaction, Project, ChartAccount, AnalyticalMetrics } from "../types";
import { IntentResolver } from "../lib/intentResolver";
import { getIdToken } from "../firebase";
import { useAuthStore } from "../stores/useAuthStore";
import { maskCardNumbers } from '../lib/cardNumberMask';
import { countBeforeWord } from '../lib/textShape';
import { fetchWithTimeout } from '../lib/fetchWithTimeout';
import { appHelpWords } from '../locales/areas/app-help';

const UNMASKED_PAYLOAD_KEYS = new Set([
  'workspaceId',
  'selectedModel',
  'id',
  'accountId',
  'customerId',
  'vendorId',
  'projectId',
  'base64Data',
  'imageBase64',
  'fileBase64',
  'mimeType',
]);

/** S-18: mask plausible card numbers in free-text fields before sending to AI routes, without altering binary/ID fields or mutating caller state. */
export function scrubAiPayloadCards<T>(value: T, key?: string, depth = 0): T {
  if (depth > 8 || value === null || value === undefined) return value;
  if (key && UNMASKED_PAYLOAD_KEYS.has(key)) return value;
  if (typeof value === 'string') {
    if (value.startsWith('data:')) return value;
    return maskCardNumbers(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map(item => scrubAiPayloadCards(item, undefined, depth + 1)) as T;
  }
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    const mime = typeof rec.mimeType === 'string' ? rec.mimeType.toLowerCase() : '';
    const binaryContent = Boolean(mime && !mime.startsWith('text/') && !mime.includes('csv') && !mime.includes('json'));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      out[k] = k === 'content' && binaryContent ? v : scrubAiPayloadCards(v, k, depth + 1);
    }
    return out as T;
  }
  return value;
}

export interface StrategicDirectives {
  directives: string[];
  scenarios: string[];
  /** null when no model answered */
  confidence: number | null;
  /** true when the AI was unavailable or failed: nothing was inferred */
  degraded?: boolean;
}

class AIService {
  /**
   * F-26 (client half): every client call to the AI route gets a hard timeout (the server
   * already bounds the model calls in externalTimeouts.ts, but a stalled response would
   * otherwise leave the UI waiting forever). An AI answer is never posted money, and every
   * caller degrades to a local fallback on failure, so aborting is safe.
   */
  private static readonly AI_CALL_TIMEOUT_MS = 120_000;

  private async callBackend<T>(task: string, payload: Record<string, unknown>): Promise<T> {
    const idToken = await getIdToken();
    const isGuest = typeof window !== 'undefined' && localStorage.getItem('isGuest') === 'true';
    if (!idToken && !isGuest) throw new Error(appHelpWords.t('aiService.authenticationRequiredAiOperationsFalling'));

    const selectedModel = typeof window !== 'undefined' ? (localStorage.getItem('lf_selected_ai_model') || 'Gemini 3.8 Flash (Default)') : 'Gemini 3.8 Flash (Default)';
    const workspaceId = payload?.workspaceId || useAuthStore.getState().currentWorkspaceId;
    const safePayload = scrubAiPayloadCards(payload);
    const response = await fetchWithTimeout("/api/ai/process", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${idToken || 'guest-token'}`
      },
      body: JSON.stringify({ task, payload: { ...safePayload, workspaceId, selectedModel } })
    }, AIService.AI_CALL_TIMEOUT_MS);

    if (!response.ok) {
      let message = appHelpWords.t('aiService.aiBackendFailure');
      try {
        const err = await response.json();
        message = err.error?.message || err.message || message;
      } catch {
        try {
          const rawText = await response.text();
          if (rawText && rawText.length < 200) {
            message = rawText;
          } else {
            message = appHelpWords.t('aiService.httpError', { status: response.status, statusText: response.statusText });
          }
        } catch {
          // Ignore text parsing fallback error
        }
      }
      throw new Error(message);
    }

    try {
      return await response.json();
    } catch (e) {
      throw new Error(appHelpWords.t('aiService.failedParseResponseFromAi'), { cause: e });
    }
  }

  async process<K extends keyof AIProcessResponses>(task: K, payload: Record<string, unknown>): Promise<AIProcessResponses[K]> {
    return await this.callBackend(task, payload);
  }

  async generateStrategicAnalysis(
    mode: 'growth' | 'stability' | 'tax-optimization' | 'exit',
    data: { metrics: AnalyticalMetrics; projects: Project[] },
    _userApiKey?: string
  ): Promise<StrategicDirectives> {
    try {
      return await this.callBackend<StrategicDirectives>('strategic-analysis', { mode, data });
    } catch (error) {
      console.warn(`[AI] strategic analysis for '${mode}' unavailable:`, error);
      // say it failed: no canned advice or confidence (strategic review, 11 Oct)
      return { directives: [], scenarios: [], confidence: null, degraded: true };
    }
  }

  async generateForecast(transactions: Transaction[], horizon: number, _userApiKey?: string) {
    const books = openBooksCurrency();
    try {
      return await this.callBackend<{ points: { date: string; value: number }[]; confidence: number | null; degraded?: boolean; anomalies: unknown[] }>('generate-forecast', { transactions: transactions.map(t => ({ ...t, totalAmountCents: baseAbsoluteTotal(t, books), currency: books })), horizon });
    } catch {
      return {
        points: transactions.map(t => ({ date: t.date, value: minorToMajor(baseAbsoluteTotal(t, books), books) })),
        confidence: null,
        degraded: true,
        anomalies: []
      };
    }
  }

  async mapTransactions(transactions: Transaction[], accounts: ChartAccount[], context: string) {
    try {
      return await this.callBackend<Transaction[]>('map-transactions', { transactions, accounts, context });
    } catch {
      return [];
    }
  }

  async analyzeTrends(transactions: Transaction[], context: string) {
    try {
      return await this.callBackend<{ trends: unknown[]; anomalies: unknown[]; strategicAdvice: string[] }>('analyze-trends', { transactions, context });
    } catch {
      return { trends: [], anomalies: [], strategicAdvice: [appHelpWords.t('aiService.aiAnalysisCouldNotRun')] };
    }
  }

  async parseQuery(query: string, context: string, categories: string[] = [], projects: string[] = [], currency?: string): Promise<Partial<ReturnType<typeof IntentResolver.resolve>>> {
    const resolved = IntentResolver.resolve(query, categories, projects, currency);
    if (resolved.category || resolved.project || resolved.minAmountCents || resolved.maxAmountCents || resolved.startDate || resolved.isAuditQuery) {
      return resolved;
    }

    try {
      return await this.callBackend<ReturnType<typeof IntentResolver.resolve>>('parse-query', { query, context, categories, projects });
    } catch {
      return {};
    }
  }

  async parseMagicEntry(input: string, categories: string[] = [], accounts: ChartAccount[] = [], projects: string[] = [], patternContext: string = "") {
    try {
      return await this.callBackend<ResolvedEntry[]>('parse-magic-entry', { input, categories, accounts, projects, patternContext });
    } catch {
      return null;
    }
  }

  async parseReceipt(file: File, userApiKey?: string, heuristicCache?: Record<string, unknown>, labels: string[] = [], fallbackCurrency?: string) {
    // a receipt that shows only a symbol ("$") is read in the books' currency, and flagged for review
    const state = useAuthStore.getState();
    const booksCurrency = fallbackCurrency ?? state.workspaces.find(w => w.id === state.currentWorkspaceId)?.currency;
    const base64Data = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve((reader.result as string).split(',')[1]);
      reader.readAsDataURL(file);
    });

    try {
      const receipt = await this.callBackend<ParsedReceiptData>('parse-receipt', {
        base64Data,
        mimeType: file.type,
        context: labels.join(', ') + (heuristicCache ? JSON.stringify(heuristicCache) : ''),
        ...(booksCurrency ? { fallbackCurrency: booksCurrency } : {}),
      });
      return scrubAiPayloadCards(receipt);
    } catch {
       return null;
    }
  }

  /** FLO-10: the exact OCR draft of a receipt or bill (minor units of its own currency); null when it could not be read. Writes nothing. */
  async readDocument(file: File, fallbackCurrency: string | undefined, workspaceId: string): Promise<import('../lib/floReceipt').DocumentDraft | null> {
    try {
      // a file the browser cannot read is an error the person sees, never a wait that does not end
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? '').split(',')[1] ?? '');
        reader.onerror = () => reject(reader.error ?? new Error(appHelpWords.t('aiService.fileCouldNotBeRead')));
        reader.readAsDataURL(file);
      });
      if (!base64Data) return null;
      const result = await this.callBackend<{ draft?: import('../lib/floReceipt').DocumentDraft }>('read-document', {
        // the workspace the person attached the file in, not whichever is open when the read finishes (Codex #1082)
        workspaceId, base64Data, mimeType: file.type, ...(fallbackCurrency ? { fallbackCurrency } : {}),
      });
      return result?.draft ? scrubAiPayloadCards(result.draft) : null;
    } catch {
      return null;
    }
  }

  async parseStatement(input: File | string, context: string = '', userApiKey?: string, heuristicCache?: Record<string, unknown>, labels: string[] = []) {
    try {
      if (typeof input === 'string') {
        const payload = { content: input, mimeType: 'text/plain', context: labels.join(', ') + context };
        const result = await this.callBackend<ResolvedEntry[] & { transactions?: ResolvedEntry[] }>('parse-statement', payload);
        return scrubAiPayloadCards(result.transactions || result || []);
      } else {
        const base64Data = await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve((reader.result as string).split(',')[1]);
          reader.readAsDataURL(input);
        });
        const payload = { content: base64Data, mimeType: input.type, context: labels.join(', ') + context };
        const result = await this.callBackend<ResolvedEntry[] & { transactions?: ResolvedEntry[] }>('parse-statement', payload);
        return scrubAiPayloadCards(result.transactions || result || []);
      }
    } catch (error) {
      console.error("Statement parsing failed:", error);
      return [];
    }
  }

  async parsePersonalTaxProfile(message: string): Promise<{
    filingStatus: 'Single' | 'Married Filing Jointly' | 'Married Filing Separately' | 'Head of Household';
    dependentsCount: number;
    state: string;
    annualIncomeCents: number;
    childTaxCreditAmountCents: number;
    explanation: string;
  }> {
    try {
      return await this.callBackend('parse-personal-tax-profile', { message });
    } catch {
      // Fallback in case of server offline/not responding during dev
      const text = message.toLowerCase();
      let filingStatus: 'Single' | 'Married Filing Jointly' | 'Married Filing Separately' | 'Head of Household' = 'Single';
      if (text.includes('married') || text.includes('spouse') || text.includes('wife') || text.includes('husband') || text.includes('jointly')) {
        filingStatus = 'Married Filing Jointly';
      } else if (text.includes('household') || text.includes('single father') || text.includes('single mother') || text.includes('single parent') || text.includes('hoh')) {
        filingStatus = 'Head of Household';
      } else if (text.includes('separate')) {
        filingStatus = 'Married Filing Separately';
      } else if (text.includes('kid') || text.includes('child') || text.includes('children')) {
        filingStatus = 'Head of Household';
      }

      let dependentsCount = 0;
      const count = countBeforeWord(text, ['kids', 'child', 'children', 'dependents']);
      if (count !== undefined) {
        dependentsCount = Number.parseInt(count, 10);
      } else if (text.includes('child') || text.includes('kid')) {
        dependentsCount = 1;
        if (text.includes('kids') || text.includes('children')) dependentsCount = 2;
      }

      let state = 'NY';
      if (text.includes('ca') || text.includes('california')) state = 'CA';
      else if (text.includes('tx') || text.includes('texas')) state = 'TX';
      else if (text.includes('fl') || text.includes('florida')) state = 'FL';
      else if (text.includes('il') || text.includes('illinois')) state = 'IL';
      else if (text.includes('oh') || text.includes('ohio')) state = 'OH';

      return {
        filingStatus,
        dependentsCount,
        state,
        annualIncomeCents: 12000000,
        childTaxCreditAmountCents: dependentsCount * 2000 * 100,
        explanation: appHelpWords.t('aiService.stagedMappedUsingClientsideAnalyzer')
      };
    }
  }
}

export const aiService = new AIService();
