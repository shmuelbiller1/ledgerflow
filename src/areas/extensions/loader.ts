/**
 * EXT-1 (Issue #1073 §5): Vertical Extension Loader & Lifecycle Registry.
 *
 * Registers built-in (and test-provided) `LedgerFlowExtension` packs once, resolves which
 * extension owns a command, checks workspace enablement, and binds extension `eventHandlers`
 * onto the `EVT-1` `DomainEventBus` with workspace-level enablement gating.
 */
import type { AnyCommandDefinition } from '../server/commands/types';
import type { Firestore, Transaction } from '../server/db/firestore';
import type { DomainEventEnvelope } from '../server/events/domainEvents';
import type { DomainEventBus } from '../server/events/outboxDispatcher';
import type { LedgerFlowExtension } from './contract';
import { loansExtension } from './loans';
import { createExtensionScopedStore } from './runtime';
import { verticalAccountingExtension } from './verticalAccounting';
import { modulesWords } from '../locales/areas/modules';

export const BUILT_IN_EXTENSIONS: readonly LedgerFlowExtension[] = [
  loansExtension,
  verticalAccountingExtension,
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class ExtensionRegistry {
  private readonly byId = new Map<string, LedgerFlowExtension>();
  private readonly commandOwners = new Map<string, LedgerFlowExtension>();

  register(extension: LedgerFlowExtension): void {
    if (this.byId.has(extension.id)) {
      throw new Error(modulesWords.t('loader.duplicateExtensionId', { id: extension.id }));
    }
    for (const depId of extension.meta.dependsOn || []) {
      if (depId === extension.id) {
        throw new Error(modulesWords.t('loader.extensionCannotDependItself', { id: extension.id }));
      }
    }
    for (const command of extension.commands || []) {
      const existingOwner = this.commandOwners.get(command.name);
      if (existingOwner) {
        throw new Error(
          modulesWords.t('loader.commandExtensionAlreadyOwned', { name: command.name, id: extension.id, id2: existingOwner.id }),
        );
      }
    }
    this.byId.set(extension.id, extension);
    for (const command of extension.commands || []) {
      this.commandOwners.set(command.name, extension);
    }
  }

  get(id: string): LedgerFlowExtension | undefined {
    return this.byId.get(id);
  }

  list(): LedgerFlowExtension[] {
    return Array.from(this.byId.values());
  }

  commands(): AnyCommandDefinition[] {
    return this.list().flatMap(ext => [...(ext.commands || [])]);
  }

  ownerOfCommand(commandName: string): LedgerFlowExtension | undefined {
    return this.commandOwners.get(commandName);
  }

  subscriberIds(): string[] {
    return this.list().flatMap(ext =>
      (ext.eventHandlers || []).map(handler => `ext.${ext.id}.${handler.id}`),
    );
  }

  isEnabledForWorkspace(workspace: Record<string, unknown> | undefined | null, extensionId: string): boolean {
    const ext = this.byId.get(extensionId);
    const defaultEnabled = ext ? ext.meta.defaultEnabled !== false : true;
    if (!workspace || !isRecord(workspace.modules)) return defaultEnabled;
    if (!(extensionId in workspace.modules)) return defaultEnabled;
    return workspace.modules[extensionId] === true;
  }

  /**
   * Subscribes all registered extension `eventHandlers` to a `DomainEventBus`, automatically
   * skipping dispatch when the extension is disabled for `envelope.workspaceId` while leaving
   * stored workspace data untouched.
   */
  bindEventHandlers(
    bus: DomainEventBus,
    options: {
      loadWorkspace?(db: Firestore, workspaceId: string): Promise<Record<string, unknown> | null>;
      runInTransaction?<T>(db: Firestore, fn: (tx: Transaction) => Promise<T>): Promise<T>;
    } = {},
  ): () => void {
    const unsubscribers: Array<() => void> = [];
    const loadWorkspace = options.loadWorkspace ?? (async (db: Firestore, workspaceId: string) => {
      const snap = await db.collection('workspaces').doc(workspaceId).get();
      return snap.exists ? (snap.data() || {}) : null;
    });

    for (const ext of this.list()) {
      for (const handler of ext.eventHandlers || []) {
        const unsubscribe = bus.subscribe(
          [...handler.eventTypes],
          `ext.${ext.id}.${handler.id}`,
          async (envelope: DomainEventEnvelope, ctx) => {
            const ws = await loadWorkspace(ctx.db, envelope.workspaceId);
            if (!this.isEnabledForWorkspace(ws, ext.id)) return;
            const invoke = async (tx: Transaction | null) => {
              const store = createExtensionScopedStore({ db: ctx.db, workspaceId: envelope.workspaceId }, tx, ext.id);
              await handler.handle(envelope, {
                workspaceId: envelope.workspaceId,
                extensionId: ext.id,
                putExtensionRecord: (key, value) => store.put(key, value),
                getExtensionRecord: key => store.get(key),
              });
            };
            if (options.runInTransaction) {
              await options.runInTransaction(ctx.db, tx => invoke(tx));
            } else {
              await invoke(null);
            }
          },
        );
        unsubscribers.push(unsubscribe);
      }
    }

    return () => {
      for (const off of unsubscribers) off();
    };
  }
}

export function createDefaultExtensionRegistry(): ExtensionRegistry {
  const registry = new ExtensionRegistry();
  for (const ext of BUILT_IN_EXTENSIONS) {
    registry.register(ext);
  }
  return registry;
}

export const extensionRegistry = createDefaultExtensionRegistry();
