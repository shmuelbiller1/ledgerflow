/**
 * EXT-1 / DA-04 (Issue #1073 §5): Vertical Extension & Domain Pack Contract.
 *
 * This module defines both:
 *  - `ExtensionManifest` (browser-safe metadata: labels, settings schema, custom fields, views,
 *    reports, and pure algorithms — zero server runtime imports), and
 *  - `LedgerFlowExtension` (full server + client pack adding typed `commands` and `eventHandlers`).
 */
import type { z } from 'zod';
import type { AlgorithmDefinition } from '../lib/algorithms/types';
import type { AnyCommandDefinition } from '../server/commands/types';
import type { DomainEventEnvelope, DomainEventType } from '../server/events/domainEvents';
import { modulesWords } from '../locales/areas/modules';

export type ExtensionBusinessType =
  | 'freelance'
  | 'service'
  | 'retail'
  | 'construction'
  | 'realestate'
  | 'nonprofit';

export type ExtensionCategory =
  | 'lending'
  | 'compliance'
  | 'industry'
  | 'operations'
  | 'analytics';

export type ExtensionTargetEntity =
  | 'transaction'
  | 'invoice'
  | 'bill'
  | 'customer'
  | 'vendor'
  | 'project'
  | 'loan'
  | 'asset';

export interface BilingualText {
  readonly en: string;
  readonly he: string;
}

export interface ExtensionMeta {
  readonly label: BilingualText;
  readonly description: BilingualText;
  readonly category: ExtensionCategory;
  /** Whether existing workspaces without explicit module flags treat this extension as active (default true). */
  readonly defaultEnabled?: boolean;
  /** Whether newly created workspaces turn this extension on by default before business-type presets (default false). */
  readonly defaultForNewWorkspace?: boolean;
  /** Optional IDs of other extensions/modules that must remain enabled while this extension is active. */
  readonly dependsOn?: readonly string[];
  /** Optional workspace collection whose row count is surfaced in Settings → Modules when turning off. */
  readonly recordCountCollection?: string;
  /** Domain collections owned by this vertical pack for scoped read/update inside `ExtensionContext`. */
  readonly ownedCollections?: readonly string[];
}

export interface ExtensionCustomFieldSpec<TSchema extends z.ZodTypeAny = z.ZodTypeAny> {
  readonly key: string;
  readonly target: ExtensionTargetEntity;
  readonly label: BilingualText;
  readonly schema: TSchema;
}

export interface ExtensionSidebarTab {
  readonly id: string;
  readonly label: BilingualText;
  readonly groupId: 'dashboard' | 'transactions' | 'reconcile' | 'money_in' | 'money_out' | 'reports' | 'settings';
  readonly isAdvanced?: boolean;
  readonly requiresOwner?: boolean;
}

export interface ExtensionRecordTab {
  readonly id: string;
  readonly entity: ExtensionTargetEntity;
  readonly label: BilingualText;
}

export interface ExtensionRecordAction {
  readonly id: string;
  readonly entity: ExtensionTargetEntity;
  readonly label: BilingualText;
  readonly commandName: string;
}

export interface ExtensionViews {
  readonly sidebarTabs?: readonly ExtensionSidebarTab[];
  readonly recordTabs?: readonly ExtensionRecordTab[];
  readonly recordActions?: readonly ExtensionRecordAction[];
}

export interface ExtensionReportContribution {
  readonly id: string;
  readonly label: BilingualText;
  readonly category?: string;
  readonly compute: (...args: never[]) => unknown;
}

export interface ExtensionEventContext {
  readonly workspaceId: string;
  readonly extensionId: string;
  putExtensionRecord(key: string, value: Record<string, unknown>): Promise<void>;
  getExtensionRecord(key: string): Promise<Record<string, unknown> | null>;
}

export interface ExtensionEventHandler<TType extends DomainEventType = DomainEventType> {
  readonly id: string;
  readonly eventTypes: readonly TType[];
  handle(envelope: DomainEventEnvelope, ctx: ExtensionEventContext): Promise<void> | void;
}

export interface ExtensionManifest<TSettings extends z.ZodTypeAny = z.ZodTypeAny> {
  readonly id: string;
  readonly version: string;
  readonly meta: ExtensionMeta;
  readonly businessTypes?: readonly ExtensionBusinessType[];
  readonly settingsSchema: TSettings;
  readonly customFields?: readonly ExtensionCustomFieldSpec[];
  readonly reports?: readonly ExtensionReportContribution[];
  readonly algorithms?: readonly AlgorithmDefinition[];
  readonly views?: ExtensionViews;
}

export interface LedgerFlowExtension<TSettings extends z.ZodTypeAny = z.ZodTypeAny>
  extends ExtensionManifest<TSettings> {
  readonly commands?: readonly AnyCommandDefinition[];
  readonly eventHandlers?: readonly ExtensionEventHandler[];
  /**
   * Optional hook used during signed archive import (`remapBackupIds`) to rewrite only
   * reference-bearing segments of an `extensionRecords.key`, leaving namespace literals,
   * plain labels, and numeric counters (such as installment numbers) unchanged.
   */
  remapRecordKey?(
    key: string,
    rawValue: Record<string, unknown> | undefined,
    remapId: (oldId: string) => string | undefined,
  ): string;
}

export function defineExtensionManifest<TSettings extends z.ZodTypeAny>(
  manifest: ExtensionManifest<TSettings>,
): ExtensionManifest<TSettings> {
  return manifest;
}

export function defineExtension<TSettings extends z.ZodTypeAny>(
  extension: LedgerFlowExtension<TSettings>,
): LedgerFlowExtension<TSettings> {
  return extension;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads namespaced custom fields for `extensionId` from `record.metadata.ext[extensionId]`.
 */
export function readExtensionCustomFields(
  metadata: unknown,
  extensionId: string,
): Record<string, unknown> {
  if (!isPlainObject(metadata)) return {};
  const extRoot = metadata.ext;
  if (!isPlainObject(extRoot)) return {};
  const ns = extRoot[extensionId];
  return isPlainObject(ns) ? { ...ns } : {};
}

/**
 * Validates and writes namespaced custom fields under `metadata.ext[extensionId]`, preserving all
 * core metadata keys and other extensions' namespaces untouched.
 */
export function writeExtensionCustomFields(
  metadata: Record<string, unknown> | undefined,
  manifest: Pick<ExtensionManifest, 'id' | 'customFields'>,
  target: ExtensionTargetEntity,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const specs = new Map(
    (manifest.customFields || [])
      .filter(spec => spec.target === target)
      .map(spec => [spec.key, spec]),
  );
  const currentNs = readExtensionCustomFields(metadata, manifest.id);
  const nextNs: Record<string, unknown> = { ...currentNs };

  for (const [key, rawValue] of Object.entries(patch)) {
    const spec = specs.get(key);
    if (!spec) {
      throw new Error(modulesWords.t('contract.unknownCustomFieldExtension', { key, id: manifest.id, target }));
    }
    if (rawValue === undefined) {
      delete nextNs[key];
    } else {
      nextNs[key] = spec.schema.parse(rawValue);
    }
  }

  const base = isPlainObject(metadata) ? { ...metadata } : {};
  const extRoot = isPlainObject(base.ext) ? { ...base.ext } : {};
  extRoot[manifest.id] = nextNs;
  base.ext = extRoot;
  return base;
}
