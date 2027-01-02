/**
 * Real lifecycle runners backed by the shared Firestore-style database (works on MemoryDb and the
 * real Postgres adapter). Every transition reads the current row, applies the pure state machine
 * with time from the phase 0 Runtime clock, and writes the row back. No Date.now() and no provider
 * call lives here; model-based tests run these runners on Postgres.
 */
import type { Firestore } from '../../../../server/db/firestore';
import type { Runtime } from '../../domain/authz/runtimePorts';
import {
  applyMembershipEvent, initialMembership,
  type MembershipEvent, type MembershipState,
} from '../../domain/lifecycles/membership';
import {
  claimOutbox, createOutboxEvent, deliverNoticeRecipients, finishOutboxAttempt,
  recordSubscriberOutcome, replayDeadLetter,
  type OutboxEventState, type OutboxRecipient,
} from '../../domain/lifecycles/outbox';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A membership event before the runner stamps it from the runtime clock. */
export type MembershipEventInput = DistributiveOmit<MembershipEvent, 'at'>;

type LifecycleRuntime = Pick<Runtime, 'clock'>;

export class MembershipRunner {
  constructor(
    private readonly db: Firestore,
    private readonly runtime: LifecycleRuntime,
    private readonly collection = 'users',
  ) {}

  private ref(personId: string) {
    return this.db.collection(this.collection).doc(personId);
  }

  async load(personId: string): Promise<MembershipState> {
    const snap = await this.ref(personId).get();
    const stored = snap.exists ? (snap.data() as Record<string, unknown> | undefined)?.membershipLifecycle : undefined;
    return stored ? stored as MembershipState : initialMembership(personId);
  }

  /** Apply one event at the runtime clock time and persist the person's lifecycle row. */
  async apply(personId: string, event: MembershipEventInput): Promise<MembershipState> {
    const current = await this.load(personId);
    const next = applyMembershipEvent(current, { ...event, at: this.runtime.clock.now() } as MembershipEvent);
    await this.ref(personId).set({ uid: personId, membershipLifecycle: next });
    return next;
  }
}

type StoredOutbox = OutboxEventState & { workspaceId: string };

export class OutboxRunner {
  constructor(
    private readonly db: Firestore,
    private readonly runtime: LifecycleRuntime,
    private readonly collection = 'outboxEvents',
  ) {}

  private ref(eventId: string) {
    return this.db.collection(this.collection).doc(eventId);
  }

  async create(eventId: string, recipients: readonly OutboxRecipient[] = [], maxAttempts?: number): Promise<OutboxEventState> {
    const state = createOutboxEvent({
      id: eventId,
      at: this.runtime.clock.now(),
      ...(maxAttempts !== undefined ? { maxAttempts } : {}),
      recipients,
    });
    await this.save(state);
    return state;
  }

  async load(eventId: string): Promise<OutboxEventState> {
    const snap = await this.ref(eventId).get();
    if (!snap.exists) throw new Error(`Outbox event ${eventId} not found`);
    const data = snap.data() as StoredOutbox | undefined;
    if (!data) throw new Error(`Outbox event ${eventId} has no data`);
    const { workspaceId: _workspaceId, ...state } = data;
    return state;
  }

  private async save(state: OutboxEventState): Promise<void> {
    const stored: StoredOutbox = { ...state, workspaceId: 'ws_lifecycle_model' };
    await this.ref(state.id).set(stored as unknown as Record<string, unknown>);
  }

  async claim(eventId: string): Promise<OutboxEventState> {
    const state = await this.load(eventId);
    const next = claimOutbox(state, this.runtime.clock.now());
    if (next !== state) await this.save(next);
    return next;
  }

  async subscriber(eventId: string, subscriberId: string, ok: boolean, error?: string): Promise<OutboxEventState> {
    const state = await this.load(eventId);
    const next = recordSubscriberOutcome(state, subscriberId, { ok, ...(error ? { error } : {}) });
    if (next !== state) await this.save(next);
    return next;
  }

  async finish(eventId: string): Promise<OutboxEventState> {
    const state = await this.load(eventId);
    const next = finishOutboxAttempt(state, this.runtime.clock.now());
    if (next !== state) await this.save(next);
    return next;
  }

  async deliverRecipients(eventId: string, isActive: (recipientId: string) => boolean): Promise<OutboxEventState> {
    const state = await this.load(eventId);
    const next = deliverNoticeRecipients(state, this.runtime.clock.now(), isActive);
    if (next !== state) await this.save(next);
    return next;
  }

  async replay(eventId: string): Promise<OutboxEventState> {
    const state = await this.load(eventId);
    const next = replayDeadLetter(state, this.runtime.clock.now());
    if (next !== state) await this.save(next);
    return next;
  }
}
