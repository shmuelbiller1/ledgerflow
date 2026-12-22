/**
 * FLO-Q (#1456): the content-free inspection helpers the quality service hands to its callers.
 *
 * Everything here formats, masks or reads: the developer-facing execution view, the report's technical
 * summary, the books the cleaner may use (in memory, from the turn's own tool results) and the short
 * server audit line. Nothing writes a quality record and nothing calls back into floQualityService.
 */
import type { Firestore } from '../db/firestore';
import { writeServerAuditLog } from './auditLogService';
import { maskId } from '../../lib/floQuality/access';
import type { BookRecords } from '../../lib/floQuality/cleaner';
import type { FloExecutionRecord } from '../../lib/floQuality/types';

/**
 * The masked ids shown on the developer pages.
 *
 * The record is rebuilt field by field, never spread: a standard page may show *metadata only*. Cleaned
 * diagnostics (`diagnostics.text` holds the customer's own question, answer and earlier messages) are
 * reduced to their audit facts here and revealed only by `readFloContent`, behind an emergency grant and
 * its access-log line. A new field added to `FloExecutionRecord` shows up on the page only once it is
 * listed below, so a text field can never leak by accident.
 */
export function maskExecutionForDeveloper(record: FloExecutionRecord): Record<string, unknown> {
  const diagnostics = record.diagnostics;
  return {
    executionId: record.executionId,
    workspaceId: maskId(record.workspaceId, 'org'),
    uid: maskId(record.uid, 'user'),
    ...(record.turnId ? { turnId: record.turnId } : {}),
    ...(record.sandboxId ? { sandboxId: maskId(record.sandboxId, 'draft') } : {}),
    scope: record.scope,
    createdAt: record.createdAt,
    plan: record.plan,
    route: record.route,
    models: record.models,
    versions: record.versions,
    latency: record.latency,
    cost: record.cost,
    tokens: record.tokens,
    retries: record.retries,
    fallbacks: record.fallbacks,
    tools: record.tools,
    clarification: record.clarification,
    ocrFieldsCorrected: record.ocrFieldsCorrected,
    verification: record.verification,
    proposal: record.proposal,
    outcome: record.outcome,
    signals: record.signals.map(signal => ({
      code: signal.code, severity: signal.severity, evidence: signal.evidence, detectedAt: signal.detectedAt,
    })),
    refusals: record.refusals ?? [],
    consent: record.consent,
    retention: record.retention,
    // That cleaned diagnostics exist, how many placeholders and when they expire — never their text.
    diagnostics: diagnostics
      ? {
        level: diagnostics.level,
        placeholders: diagnostics.placeholders,
        credentialsRemoved: diagnostics.credentialsRemoved,
        cleanerVersion: diagnostics.cleanerVersion,
        cleanedAt: diagnostics.cleanedAt,
        expiresAt: diagnostics.expiresAt,
      }
      : null,
  };
}

/** Collect record names, document numbers and amounts from tool results so the cleaner can use the books first. */
export function bookRecordsFromToolResults(results: readonly unknown[]): { books: BookRecords; amountCents: number[] } {
  const customers = new Set<string>();
  const vendors = new Set<string>();
  const employees = new Set<string>();
  const accounts = new Set<string>();
  const projects = new Set<string>();
  const documentNumbers = new Set<string>();
  const taxIds = new Set<string>();
  const amountCents = new Set<number>();
  let visited = 0;

  const walk = (value: unknown, depth: number) => {
    if (visited > 20_000 || depth > 6) return;
    visited += 1;
    if (Array.isArray(value)) { for (const item of value.slice(0, 500)) walk(item, depth + 1); return; }
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (typeof item === 'string' && item.length >= 2 && item.length <= 120) {
        if (key === 'name' || key === 'customerName' || key === 'vendorName') {
          if (/customer/i.test(key)) customers.add(item);
          else if (/vendor/i.test(key)) vendors.add(item);
          else { customers.add(item); vendors.add(item); }
        }
        if (key === 'accountName' || key === 'account') accounts.add(item);
        if (key === 'projectName' || key === 'project') projects.add(item);
        if (key === 'employeeName' || key === 'employee') employees.add(item);
        if (/^(number|invoiceNumber|billNumber|paymentNumber|documentNumber|reference)$/i.test(key)) documentNumbers.add(item);
        if (/taxId|vatNumber|companyNumber/i.test(key)) taxIds.add(item);
      }
      if (typeof item === 'number' && /cents$/i.test(key) && Number.isFinite(item)) amountCents.add(Math.trunc(item));
      if (item && typeof item === 'object') walk(item, depth + 1);
    }
  };
  for (const result of results) walk(result, 0);
  const list = (values: Set<string>) => [...values].slice(0, 200);
  return {
    books: {
      customers: list(customers), vendors: list(vendors), employees: list(employees),
      accounts: list(accounts), projects: list(projects), documentNumbers: list(documentNumbers), taxIds: list(taxIds),
    },
    amountCents: [...amountCents].slice(0, 200),
  };
}

/** A short, content-free line for a server audit entry (the access log carries the full access trail). */
export async function auditFloAccess(db: Firestore, input: { actorUid: string; actorEmail: string; action: string; workspaceId: string; details: string }): Promise<void> {
  await writeServerAuditLog({
    workspaceId: input.workspaceId, uid: input.actorUid, email: input.actorEmail, action: input.action,
    entityType: 'floQuality', entityId: input.workspaceId,
    details: { description: input.details, before: null, after: null },
  }, { db });
}
