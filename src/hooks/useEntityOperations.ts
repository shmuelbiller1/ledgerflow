import { whatEntriesAreFor } from '../areas/accounting/domain/accountForEntry';
import { confirmDuplicateOverride } from '../areas/accounting/ui/duplicateConfirmation';
import { toast } from 'sonner';
import { useCallback, useRef, useState } from 'react';
import { db } from '../firebase';
import { useCurrentRole } from '../hooks/useCurrentRole';
import { deliveryPhrase, preferredDelivery, sendsByEmail } from '../lib/delivery';
import { collection, doc } from '../lib/db/firestore';
import { guestSession, SAMPLE_WORKSPACE_ID } from '../lib/db/guestDatabase';
import { handleFirestoreError, OperationType } from '../lib/firebaseUtils';
import { workspaceActor } from '../lib/guestActor';
import { openedRecord, rememberSaved } from '../lib/openedRecord';
import { classifySaveFailure, type SaveFailure, type SaveOperation } from '../lib/saveRetry';
import { reportError } from '../lib/utils';
import {
  approvalForSave,
  holdsSending,
  isIssuedForApproval,
  normalizeInvoiceApproval,
  type InvoiceApprovalRecord,
} from '../lib/invoiceApproval';
import { learnedPatternId } from '../lib/learnedPatterns';
import { deletePlainRecord, savePlainRecord } from '../lib/recordWrites';
import {
  isStaleDocumentCommandContext,
  type CommandTransportContext,
} from '../lib/commandTransport';
import { runCommand as runServerCommand } from '../lib/runCommand';
import { savedInOtherWorkspace, workspaceChangedSince } from '../lib/saveWorkspace';
import { RMAS_METADATA_FIELD, WARRANTIES_METADATA_FIELD } from '../lib/warehouseRecords';
import {
  getWorkspaceCommandTransport,
  readSavedDocumentRecord,
} from '../services/commandTransportService';
import { postingToday } from '../services/ledgerPost/postingCore';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Customer, Estimate, Invoice, TransactionLine } from '../types';
import { actionsWords } from '../locales/areas/actions';
import { useArea } from '../locales/useArea';
import { useBookCurrency } from './useBookCurrency';

interface EntityInput {
  customerId?: string;
  vendorId?: string;
  description?: string;
  vendorName?: string;
  customerName?: string;
  categoryId?: string;
  categoryName?: string;
  status?: string;
  forceSend?: boolean;
  /** the record as its form showed it when opened; sent with the save, never saved (see changedSinceOpened). Without it a record is compared with the list on the screen */
  openedAs?: object;
  lines?: { accountId?: string; accountName?: string }[];
}

/**
 * F-8: request identity of one save attempt (reused on retry so the server deduplicates/replays it).
 */
interface SaveAttemptIdentity {
  id: string;
  operationId: string;
  timestamp: string;
  postingDay: string;
  /** What the screen showed: a retry sends the same, or the server takes it for another request. */
  opened?: { opened?: Record<string, unknown> };
  /** Preserved across retries so a "Save & Send" whose first attempt committed before dropping still emails. */
  invoiceUpdateSnapshot?: {
    finalData: Record<string, unknown>;
    previousInvoice?: Invoice;
    emailAfterSave: boolean;
  };
}

function newSaveAttemptIdentity(id: string): SaveAttemptIdentity {
  return {
    id,
    operationId: crypto.randomUUID().replaceAll('-', ''),
    timestamp: new Date().toISOString(),
    postingDay: postingToday(),
  };
}

interface InvoiceForEmail {
  customerId?: string;
  metadata?: Record<string, unknown>;
  amountCents?: number;
  exchangeRate?: number;
  status?: string;
  approval?: InvoiceApprovalRecord;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertCustomerHistoryServerManaged(path: string, data: Record<string, unknown>): void {
  if (path !== 'customers') return;
  const protectedKeys = [WARRANTIES_METADATA_FIELD, RMAS_METADATA_FIELD];
  const metadata = data.metadata;
  const patchesProtectedSubtree = isRecord(metadata) && protectedKeys.some(key => Object.hasOwn(metadata, key));
  const patchesProtectedPath = Object.keys(data).some(field => protectedKeys.some(key => {
    const protectedPath = `metadata.${key}`;
    return field === protectedPath || field.startsWith(`${protectedPath}.`);
  }));
  if (patchesProtectedSubtree || patchesProtectedPath) {
    throw new Error(actionsWords.t('useEntityOperations.warrantyReturnAuthorizationHistoryCan'));
  }
}

function documentDataAndOverride(data: Record<string, unknown>): { document: Record<string, unknown>; override?: { reason: string } } {
  const { creditLimitOverride, ...document } = data;
  return {
    document,
    ...(isRecord(creditLimitOverride) && typeof creditLimitOverride.reason === 'string'
      ? { override: { reason: creditLimitOverride.reason } }
      : {}),
  };
}

/** The record as the open list has it. */
function listedRecord(path: string, id: string): object | undefined {
  const rows = (useLedgerStore.getState() as unknown as Record<string, unknown>)[path];
  return Array.isArray(rows) ? (rows as { id?: string }[]).find(row => row?.id === id) : undefined;
}

export function useEntityOperations() {
  const t = useArea(actionsWords);
  const user = useAuthStore(workspaceActor);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const homeCurrency = useBookCurrency();
  const role = useCurrentRole();
  const analyticalPatternCache = useLedgerStore(s => s.analyticalPatternCache);

  const runDocumentCommand = async (
    name: string,
    workspaceId: string,
    input: Record<string, unknown>,
    extra?: Partial<CommandTransportContext>,
  ) => {
    if (!user?.uid) throw new Error(t('useEntityOperations.signBeforeRunningDocumentCommand'));
    const sampleSession = extra && 'sampleSession' in extra ? extra.sampleSession : guestSession();
    const transport = getWorkspaceCommandTransport(workspaceId, sampleSession);
    const context = {
      workspaceId,
      actorUid: user.uid,
      homeCurrency,
      sampleSession,
      ...extra,
    };
    try {
      return await transport.execute(name, input, context);
    } catch (error) {
      // F-8: a repeated bill is refused until the person confirms it is really new; the retry carries the confirmation.
      if (!confirmDuplicateOverride(error)) throw error;
      return transport.execute(name, { ...input, confirmDuplicate: true }, context);
    }
  };

  const syncEntityBalance = async (
    entityType: 'customers' | 'vendors',
    entityId: string,
    sampleSession: object | null,
  ) => {
    if (!entityId || !currentWorkspaceId) return;
    try {
      await runDocumentCommand(
        entityType === 'customers' ? 'customer.balance' : 'vendor.balance',
        currentWorkspaceId,
        { id: entityId },
        { sampleSession },
      );
    } catch (e) {
      console.warn(`[useEntityOperations] balanceCents sync deferred for ${entityType}/${entityId}`, e);
      toast.warning(entityType === 'customers' ? t('useEntityOperations.documentWasSavedButCustomer') : t('useEntityOperations.documentWasSavedButVendor'));
    }
  };

  const recordLearnedPattern = async (description: string, accountId: string, accountName: string) => {
    if (!user || !currentWorkspaceId || !description) return;
    const cleanDesc = description.toLowerCase().trim();
    if (cleanDesc.length < 3 || !learnedPatternId(cleanDesc)) return;
    try {
      const existing = analyticalPatternCache[cleanDesc];
      await runDocumentCommand(
        'autorule.learn',
        currentWorkspaceId,
        { description: cleanDesc, accountId, accountName },
        { patternCount: existing?.count || 0 },
      );
    } catch (e) {
      console.warn('Soft learning deferred', e);
    }
  };

  const approvalStamp = (
    merged: Invoice,
    wasIssued: boolean,
    now: string,
  ): { approval?: InvoiceApprovalRecord } => {
    const ws = useAuthStore.getState().getCurrentWorkspace();
    const settings = normalizeInvoiceApproval(ws?.invoiceApproval);
    if (!settings.enabled) return {};
    if (wasIssued || 'approval' in merged) return {};
    const stamp = approvalForSave(
      merged,
      settings,
      { role, uid: user?.uid, now, twoPerson: ws?.twoPersonRule === true },
      homeCurrency,
    );
    return stamp ? { approval: stamp } : {};
  };

  const announceSaved = (message: string, workspaceId: string | null | undefined) => {
    if (workspaceId && workspaceChangedSince(workspaceId)) toast.info(savedInOtherWorkspace(t('useEntityOperations.it'), workspaceId));
    else toast.success(message);
  };

  /**
   * F-8: the last save that failed on the way out (never reached the server). The form shows it
   * and offers Retry; the retry re-sends the identical save, so nothing the person typed is lost
   * and nothing is recorded twice. Only failures that are safe to resend are remembered.
   */
  const [saveFailure, setSaveFailure] = useState<SaveFailure | null>(null);
  const retryRef = useRef<{ failure: SaveFailure; rerun: () => Promise<unknown> } | null>(null);
  const saveSeqRef = useRef(0);
  const retryingRef = useRef(false);

  const beginAttempt = (id: string, identity?: SaveAttemptIdentity) => {
    if (!identity) {
      saveSeqRef.current += 1;
      retryRef.current = null;
      setSaveFailure(null);
    }
    return { attempt: identity ?? newSaveAttemptIdentity(id), seq: saveSeqRef.current };
  };

  const recordSaveFailure = (
    error: unknown,
    operation: SaveOperation,
    rerun: () => Promise<unknown>,
    seq: number,
    path?: string,
    id?: string,
  ): boolean => {
    const failure = classifySaveFailure(error, operation, path, id);
    if (!failure) return false;
    if (seq === saveSeqRef.current) {
      retryRef.current = { failure, rerun };
      setSaveFailure(failure);
    }
    return true;
  };

  /**
   * F-8: re-send the saved save that failed. Resolves with the rerun's own result — the saved
   * document for a create, true/false for an update or delete — or false when the retry failed
   * again. Callers use the result (an invoice create needs its id to finish the save workflow).
   */
  const retryLastSave = useCallback(async (): Promise<unknown> => {
    if (retryingRef.current) return false;
    const attempt = retryRef.current;
    if (!attempt) return false;
    const seq = saveSeqRef.current;
    retryingRef.current = true;
    retryRef.current = null;
    setSaveFailure(null);
    try {
      const result = await attempt.rerun();
      if (result === false) return false;
      return result;
    } catch (error) {
      // The retry failed too: keep the affordance with the newest failure (or drop it when the
      // server has now answered with a refusal — retrying a refusal is not an option).
      const failure = classifySaveFailure(error, attempt.failure.operation, attempt.failure.path, attempt.failure.id);
      if (failure && seq === saveSeqRef.current) {
        retryRef.current = { failure, rerun: attempt.rerun };
        setSaveFailure(failure);
      }
      return false;
    } finally {
      retryingRef.current = false;
    }
  }, []);

  const dismissSaveFailure = useCallback(() => {
    saveSeqRef.current += 1;
    retryRef.current = null;
    setSaveFailure(null);
  }, []);

  const addEntity = async <T extends object>(
    path: string,
    data: T & EntityInput,
    successMsg?: string,
    identity?: SaveAttemptIdentity,
  ) => {
    if (!user || !currentWorkspaceId) return;
    const sampleSession = guestSession();
    const { attempt, seq } = beginAttempt(doc(collection(db, path)).id, identity);
    try {
      assertCustomerHistoryServerManaged(path, data as Record<string, unknown>);
      let docId = attempt.id;
      const finalData = {
        ...data,
        id: docId,
        uid: user.uid,
        workspaceId: currentWorkspaceId,
        createdAt: attempt.timestamp,
        ...(path === 'invoices' ? approvalStamp(data as unknown as Invoice, false, attempt.timestamp) : {}),
      };

      if (path === 'invoices') {
        const { document, override } = documentDataAndOverride(finalData);
        const posted = await runDocumentCommand(
          'invoice.create',
          currentWorkspaceId,
          {
            invoice: document,
            postingDay: attempt.postingDay,
            ...(override ? { creditLimitOverride: override } : {}),
          },
          { sampleSession, localRecord: finalData, operationId: attempt.operationId },
        );
        if (typeof posted.cogsPendingReason === 'string') toast.warning(posted.cogsPendingReason);
        if (finalData.customerId) void syncEntityBalance('customers', finalData.customerId, sampleSession);
      } else if (path === 'bills') {
        await runDocumentCommand(
          'bill.create',
          currentWorkspaceId,
          { bill: finalData, postingDay: attempt.postingDay },
          { sampleSession, localRecord: finalData, operationId: attempt.operationId },
        );
        if (finalData.vendorId) void syncEntityBalance('vendors', finalData.vendorId, sampleSession);
      } else if (path === 'creditNotes') {
        await runDocumentCommand(
          'creditnote.create',
          currentWorkspaceId,
          { creditNote: finalData, postingDay: attempt.postingDay },
          { sampleSession, localRecord: finalData, operationId: attempt.operationId },
        );
      } else if (path === 'vendorCredits') {
        await runDocumentCommand(
          'vendorcredit.create',
          currentWorkspaceId,
          { vendorCredit: finalData, postingDay: attempt.postingDay },
          { sampleSession, localRecord: finalData, operationId: attempt.operationId },
        );
      } else if (path === 'customers') {
        const customer = { ...data, id: docId, workspaceId: currentWorkspaceId } as Record<string, unknown>;
        delete customer.uid;
        delete customer.createdAt;
        delete customer.balanceCents;
        await runDocumentCommand('customer.create', currentWorkspaceId, { customer }, { sampleSession, localRecord: finalData, operationId: attempt.operationId });
      } else if (path === 'vendors') {
        const vendor = { ...data, id: docId, workspaceId: currentWorkspaceId } as Record<string, unknown>;
        delete vendor.uid;
        delete vendor.createdAt;
        delete vendor.updatedAt;
        delete vendor.balanceCents;
        await runDocumentCommand('vendor.create', currentWorkspaceId, { vendor }, { sampleSession, localRecord: finalData, operationId: attempt.operationId });
      } else if (path === 'transactions') {
        await runServerCommand({
          path: '/api/v1/transactions',
          method: 'POST',
          body: { workspaceId: currentWorkspaceId, transaction: finalData },
          headers: { 'Idempotency-Key': attempt.operationId },
        });
      } else if (path === 'reconciliations' || path === 'payments' || path === 'journalEntries') {
        throw new Error(t('useEntityOperations.directBrowserCreationDisabledUse', { path }));
      } else if (path === 'chartAccounts') {
        const account = finalData as Record<string, unknown>;
        const created = await runDocumentCommand(
          'chartaccount.create',
          currentWorkspaceId,
          {
            code: String(account.code || ''),
            name: String(account.name || ''),
            type: String(account.type || ''),
            ...(account.category ? { category: String(account.category) } : {}),
            ...(account.description ? { description: String(account.description) } : {}),
          },
          { sampleSession, localRecord: finalData, operationId: attempt.operationId },
        );
        const createdId = (created as { id?: unknown } | undefined)?.id;
        if (typeof createdId === 'string' && createdId) docId = createdId;
      } else {
        await savePlainRecord(currentWorkspaceId, path, docId, finalData, {
          create: true,
          operationId: attempt.operationId,
        });
      }

      if (data.description || data.vendorName || data.customerName) {
        const desc = data.description || data.vendorName || data.customerName;
        if (data.lines && data.lines.length > 0) {
          // the account it was for, never the bank it was paid from
          const [mainLine] = whatEntriesAreFor(useLedgerStore.getState().accounts).lines({ lines: data.lines as TransactionLine[] });
          if (mainLine.accountId && mainLine.accountName && mainLine.accountName !== 'Uncategorized') {
            void recordLearnedPattern(desc as string, mainLine.accountId, mainLine.accountName);
          }
        } else if (data.categoryId && data.categoryName) {
          void recordLearnedPattern(desc as string, data.categoryId, data.categoryName);
        }
      }

      if (successMsg) announceSaved(successMsg, currentWorkspaceId);
      if (path === 'invoices' && finalData.status === 'sent') await sendInvoiceEmail(docId, finalData);

      return doc(db, path, docId);
    } catch (error) {
      if (recordSaveFailure(error, 'create', () => addEntity(path, data, successMsg, attempt), seq, path)) {
        reportError(error, OperationType.CREATE, path, undefined);
        throw error;
      }
      if (!isStaleDocumentCommandContext(error)) handleFirestoreError(error, OperationType.CREATE, path);
    }
  };

  /**
   * #1333 P0.4: the quote's conversion in one request — the draft invoice the screen built (the whole
   * quote's, or one part of an accepted order) and the quote's stage travel together and the server
   * commits both in one transaction, so a failure between the two writes — or a double click, or a second
   * screen — cannot leave two invoices on one quote; a repeat finds the invoice that exists and returns it.
   */
  const convertEstimate = async (
    est: Estimate,
    invoiceDraft: Record<string, unknown>,
    // operationId: the caller derives a STABLE id for the same logical attempt (order + part +
    // billed-so-far), so a second tab or a resend replays the first result instead of billing twice.
    options: {
      partCents?: number;
      milestoneId?: string;
      operationId?: string;
      preparedAttempt?: { invoice: Record<string, unknown>; postingDay: string };
      onPrepared?: (prepared: { invoice: Record<string, unknown>; postingDay: string }) => void;
    } = {},
  ): Promise<{ estimateId: string; invoiceId: string; invoiceNumber: string; created: boolean }> => {
    if (!user || !currentWorkspaceId) throw new Error(t('useEntityOperations.signBeforeConvertingQuote'));
    const sampleSession = guestSession();
    const attempt = options.preparedAttempt ? undefined : newSaveAttemptIdentity(doc(collection(db, 'invoices')).id);
    // Keep the full stamped request envelope for ambiguous retries; regenerating it would change the
    // invoice id, timestamp and command input under the same idempotency key.
    const finalData: Record<string, unknown> = options.preparedAttempt?.invoice || {
      ...invoiceDraft,
      id: attempt!.id,
      uid: user.uid,
      workspaceId: currentWorkspaceId,
      createdAt: attempt!.timestamp,
      ...approvalStamp(invoiceDraft as unknown as Invoice, false, attempt!.timestamp),
    };
    const postingDay = options.preparedAttempt?.postingDay || attempt!.postingDay;
    if (!options.preparedAttempt) options.onPrepared?.({ invoice: finalData, postingDay });
    const { document, override } = documentDataAndOverride(finalData);
    const result = await runDocumentCommand(
      'estimate.convert',
      currentWorkspaceId,
      {
        id: est.id,
        invoice: document,
        postingDay,
        ...(options.partCents !== undefined ? { partCents: options.partCents } : {}),
        ...(options.milestoneId ? { milestoneId: options.milestoneId } : {}),
        ...(override ? { creditLimitOverride: override } : {}),
      },
      { sampleSession, localRecord: finalData, operationId: options.operationId ?? attempt?.operationId },
    );
    if (typeof result.cogsPendingReason === 'string') toast.warning(result.cogsPendingReason);
    if (finalData.customerId) void syncEntityBalance('customers', String(finalData.customerId), sampleSession);
    const invoiceNumber = typeof invoiceDraft.number === 'string' ? invoiceDraft.number : '';
    return {
      estimateId: String(result.estimateId || est.id),
      invoiceId: String(result.invoiceId || finalData.id || attempt?.id || ''),
      invoiceNumber: String(result.invoiceNumber || invoiceNumber),
      created: result.created !== false,
    };
  };

  const sendInvoiceEmail = async (id: string, invoiceData: InvoiceForEmail) => {
    if (!currentWorkspaceId) return false;
    if (currentWorkspaceId === SAMPLE_WORKSPACE_ID || useAuthStore.getState().isGuest) {
      toast.info(t('useEntityOperations.savedSampleCompanyDemoInvoices'));
      return false;
    }
    if (holdsSending(invoiceData, useAuthStore.getState().getCurrentWorkspace()?.invoiceApproval, homeCurrency)) {
      toast.info(t('useEntityOperations.invoiceWasSavedNotEmailed'));
      return false;
    }
    const customer = invoiceData.customerId ? await readSavedDocumentRecord<Customer>('customers', invoiceData.customerId) : undefined;
    if (!sendsByEmail(customer)) {
      toast.info(t('useEntityOperations.invoiceWasSavedWasNot', { name: customer?.name || t('useEntityOperations.customer2'), deliveryPhrase: deliveryPhrase(preferredDelivery(customer)) }));
      return false;
    }
    const to = String(invoiceData.metadata?.sentTo || customer?.email || '').trim();
    if (!to) {
      toast.error(t('useEntityOperations.invoiceWasNotEmailedCustomer'));
      return false;
    }
    try {
      const data = await runServerCommand<{ to?: string }>({
        path: `/api/v1/workspaces/${encodeURIComponent(currentWorkspaceId)}/emails/invoices/${encodeURIComponent(id)}`,
        method: 'POST',
        body: {
          template: 'invoice',
          to,
          ...(typeof invoiceData.metadata?.emailSubject === 'string' ? { subject: invoiceData.metadata.emailSubject } : {}),
          ...(typeof invoiceData.metadata?.emailBody === 'string' ? { body: invoiceData.metadata.emailBody } : {}),
        },
      });
      toast.success(t('useEntityOperations.invoiceEmailed', { to: String(data.to) }));
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? t('useEntityOperations.invoiceWasSavedButNot', { reason: err.message }) : t('useEntityOperations.invoiceWasSavedButNot2'));
      return false;
    }
  };

  const updateEntity = async <T extends object>(
    path: string,
    id: string,
    updates: T & EntityInput,
    successMsg?: string,
    identity?: SaveAttemptIdentity,
  ) => {
    const sampleSession = guestSession();
    const { attempt, seq } = beginAttempt(id, identity);
    try {
      const { forceSend, openedAs, ...changes } = updates || {};
      const snapshot = path === 'invoices' ? attempt.invoiceUpdateSnapshot : undefined;
      const finalData: Record<string, unknown> = snapshot
        ? snapshot.finalData
        : {
            ...changes,
            updatedAt: attempt.timestamp,
          };
      assertCustomerHistoryServerManaged(path, finalData);

      const previousInvoice = path === 'invoices'
        ? (snapshot ? snapshot.previousInvoice : await readSavedDocumentRecord<Invoice>('invoices', id))
        : undefined;
      if (path === 'invoices' && !snapshot && previousInvoice) {
        const stamped = approvalStamp(
          { ...previousInvoice, ...finalData } as Invoice,
          isIssuedForApproval(previousInvoice.status),
          attempt.timestamp,
        );
        if (stamped.approval) Object.assign(finalData, stamped);
      }
      const emailAfterSave = snapshot
        ? snapshot.emailAfterSave
        : path === 'invoices' && finalData.status === 'sent' && (previousInvoice?.status !== 'sent' || Boolean(forceSend));
      if (path === 'invoices' && !snapshot) {
        attempt.invoiceUpdateSnapshot = { finalData, previousInvoice, emailAfterSave };
      }

      const shown = openedAs ?? (path === 'invoices' || path === 'bills' ? undefined : listedRecord(path, id));
      const asOpened = (data: Record<string, unknown>) => (attempt.opened ??= openedRecord(path, id, shown, data));
      if (path === 'invoices') {
        if (!user || !currentWorkspaceId) throw new Error(t('useEntityOperations.signChooseWorkspaceBeforeUpdating'));
        const existingInvoice = previousInvoice || {};
        const { document, override } = documentDataAndOverride(finalData);
        const posted = await runDocumentCommand(
          'invoice.update',
          currentWorkspaceId,
          {
            id,
            data: document,
            postingDay: attempt.postingDay,
            ...asOpened(document),
            ...(override ? { creditLimitOverride: override } : {}),
          },
          { sampleSession, localRecord: finalData, operationId: attempt.operationId },
        );
        if (typeof posted.cogsPendingReason === 'string') toast.warning(posted.cogsPendingReason);
        for (const custId of new Set(
          [finalData.customerId, (existingInvoice as Partial<Invoice>).customerId].filter(
            (v): v is string => Boolean(v),
          ),
        )) {
          void syncEntityBalance('customers', custId, sampleSession);
        }
      } else if (path === 'bills') {
        if (!user || !currentWorkspaceId) throw new Error(t('useEntityOperations.signChooseWorkspaceBeforeUpdating2'));
        const existingBill = (await readSavedDocumentRecord<{ vendorId?: string }>('bills', id)) || {};
        await runDocumentCommand(
          'bill.update',
          currentWorkspaceId,
          { id, data: finalData, postingDay: attempt.postingDay, ...asOpened(finalData) },
          { sampleSession, localRecord: finalData, operationId: attempt.operationId },
        );
        for (const vendId of new Set(
          [finalData.vendorId, existingBill.vendorId].filter((v): v is string => Boolean(v)),
        )) {
          void syncEntityBalance('vendors', vendId, sampleSession);
        }
      } else if (path === 'creditNotes') {
        if (!user || !currentWorkspaceId) throw new Error(t('useEntityOperations.signChooseWorkspaceBeforeUpdating3'));
        await runDocumentCommand(
          'creditnote.update',
          currentWorkspaceId,
          { id, data: finalData, postingDay: attempt.postingDay, ...asOpened(finalData) },
          { sampleSession, localRecord: finalData, operationId: attempt.operationId },
        );
      } else if (path === 'vendorCredits') {
        if (!user || !currentWorkspaceId) throw new Error(t('useEntityOperations.signChooseWorkspaceBeforeUpdating4'));
        await runDocumentCommand(
          'vendorcredit.update',
          currentWorkspaceId,
          { id, data: finalData, postingDay: attempt.postingDay, ...asOpened(finalData) },
          { sampleSession, localRecord: finalData, operationId: attempt.operationId },
        );
      } else if (path === 'customers' || path === 'vendors') {
        if (!user || !currentWorkspaceId) throw new Error(t('useEntityOperations.signChooseWorkspaceBeforeUpdating5'));
        const { updatedAt: _updatedAt, ...data } = finalData;
        await runDocumentCommand(
          path === 'customers' ? 'customer.update' : 'vendor.update',
          currentWorkspaceId,
          { id, data, ...asOpened(data) },
          { sampleSession, localRecord: finalData, operationId: attempt.operationId },
        );
      } else if (path === 'transactions' && currentWorkspaceId) {
        await runServerCommand({
          path: `/api/v1/transactions/${encodeURIComponent(id)}`,
          method: 'PUT',
          body: { workspaceId: currentWorkspaceId, partialUpdate: finalData },
          headers: { 'Idempotency-Key': attempt.operationId },
        });
      } else if (path === 'reconciliations' || path === 'payments' || path === 'journalEntries') {
        throw new Error(t('useEntityOperations.directBrowserUpdatesDisabledUse', { path }));
      } else {
        const localData: Record<string, unknown> = { ...finalData };
        if (!currentWorkspaceId) throw new Error(t('useEntityOperations.signChooseWorkspaceBeforeUpdating6'));
        await savePlainRecord(currentWorkspaceId, path, id, localData, { operationId: attempt.operationId, ...asOpened(localData) });
      }
      rememberSaved(path, id, shown, finalData);

      if (successMsg) announceSaved(successMsg, currentWorkspaceId);
      if (emailAfterSave) await sendInvoiceEmail(id, { ...(previousInvoice || {}), ...finalData });
      return true;
    } catch (error) {
      if (recordSaveFailure(error, 'update', () => updateEntity(path, id, updates, successMsg, attempt), seq, path, id)) {
        reportError(error, OperationType.UPDATE, `${path}/${id}`, undefined);
        throw error;
      }
      if (!isStaleDocumentCommandContext(error)) handleFirestoreError(error, OperationType.UPDATE, `${path}/${id}`);
      return false;
    }
  };

  const deleteEntity = async (path: string, id: string, successMsg?: string, identity?: SaveAttemptIdentity) => {
    const sampleSession = guestSession();
    const { attempt, seq } = beginAttempt(id, identity);
    try {
      if (path === 'invoices') {
        if (!user || !currentWorkspaceId) throw new Error(t('useEntityOperations.signChooseWorkspaceBeforeDeleting'));
        const existingInvoice = await readSavedDocumentRecord<Invoice>('invoices', id);
        await runDocumentCommand('invoice.delete', currentWorkspaceId, { id, postingDay: attempt.postingDay }, { sampleSession, operationId: attempt.operationId });
        if (existingInvoice?.customerId) void syncEntityBalance('customers', existingInvoice.customerId, sampleSession);
      } else if (path === 'bills') {
        if (!user || !currentWorkspaceId) throw new Error(t('useEntityOperations.signChooseWorkspaceBeforeDeleting2'));
        const existingBill = await readSavedDocumentRecord<{ vendorId?: string }>('bills', id);
        await runDocumentCommand('bill.delete', currentWorkspaceId, { id, postingDay: attempt.postingDay }, { sampleSession, operationId: attempt.operationId });
        if (existingBill?.vendorId) void syncEntityBalance('vendors', existingBill.vendorId, sampleSession);
      } else if (path === 'creditNotes') {
        if (!user || !currentWorkspaceId) throw new Error(t('useEntityOperations.signChooseWorkspaceBeforeDeleting3'));
        await runDocumentCommand('creditnote.delete', currentWorkspaceId, { id, postingDay: attempt.postingDay }, { sampleSession, operationId: attempt.operationId });
      } else if (path === 'vendorCredits') {
        if (!user || !currentWorkspaceId) throw new Error(t('useEntityOperations.signChooseWorkspaceBeforeDeleting4'));
        await runDocumentCommand('vendorcredit.delete', currentWorkspaceId, { id, postingDay: attempt.postingDay }, { sampleSession, operationId: attempt.operationId });
      } else if (path === 'transactions' && currentWorkspaceId) {
        await runServerCommand({
          path: `/api/v1/transactions/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(currentWorkspaceId)}`,
          method: 'DELETE',
          headers: { 'Idempotency-Key': attempt.operationId },
        });
      } else if (path === 'reconciliations' || path === 'payments' || path === 'journalEntries') {
        throw new Error(
          path === 'reconciliations'
            ? t('useEntityOperations.completedReconciliationsCannotBeDeleted')
            : t('useEntityOperations.directBrowserDeletionDisabledUse', { path }),
        );
      } else {
        if (!currentWorkspaceId) throw new Error(t('useEntityOperations.signChooseWorkspaceBeforeDeleting5'));
        await deletePlainRecord(currentWorkspaceId, path, id, attempt.operationId);
      }

      if (successMsg) announceSaved(successMsg, currentWorkspaceId);
      return true;
    } catch (error) {
      if (recordSaveFailure(error, 'delete', () => deleteEntity(path, id, successMsg, attempt), seq, path, id)) {
        reportError(error, OperationType.DELETE, `${path}/${id}`, undefined);
        throw error;
      }
      if (!isStaleDocumentCommandContext(error)) handleFirestoreError(error, OperationType.DELETE, `${path}/${id}`);
      return false;
    }
  };

  const runCommand = async (name: string, input: Record<string, unknown>, successMsg?: string) => {
    if (!user || !currentWorkspaceId) throw new Error(t('useEntityOperations.signChooseWorkspaceBeforeRunning'));
    const result = await runDocumentCommand(name, currentWorkspaceId, input);
    if (successMsg) announceSaved(successMsg, currentWorkspaceId);
    return result;
  };

  return {
    addEntity,
    convertEstimate,
    updateEntity,
    deleteEntity,
    sendInvoiceEmail,
    runCommand,
    lastSaveFailure: saveFailure,
    retryLastSave,
    dismissSaveFailure,
  };
}
