/**
 * #1319 seller commands: Path A client provisioning, caller-supplied rate plan settings, metering
 * preview and durable metering runs. The pure metering rules live in `src/lib/sellerBilling.ts`;
 * the services own the scoped reads and records. No command sets a price, saves an invoice, calls
 * Stripe or charges money.
 */
import { nonempty, optionalNonempty, z } from '../../lib/validation';
import { OWNERS, type CommandDefinition } from './types';
import { CommandRefusal } from '../utils/commandExecutor';
import { assertFirmClientCapacity } from '../services/planLimitEnforcement';
import { buildProvisionedClientWorkspace,
  sellerGroupProblem,
  SellerProvisioningError,
} from '../services/sellerProvisioningService';
import {
  SELLER_BILLING_RUNS,
  previewSellerMetering,
  sellerPlanProblem,
  type SellerMeteringPreview,
} from '../services/sellerMeteringService';
import {
  SELLER_BILLING_PERIOD,
  saveSellerMeteringRunInTransaction,
  type SellerMeteringRunInput,
  type SellerMeteringRunOutcome,
} from '../services/sellerBillingRunService';

const planSchema = z.object({
  currency: z.string().regex(/^[A-Za-z]{3}$/, 'currency must be a three-letter ISO currency code'),
  perBookMinor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  bookTiers: z.array(z.object({
    upTo: z.number().int().positive().max(1_000_000).nullable(),
    perBookMinor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  }).strict()).min(1).max(50).optional(),
  perSeatMinor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  includedSeatsPerBook: z.number().int().min(0).max(1_000_000).optional(),
  seatBasis: z.enum(['per_workspace_seat', 'distinct_person']).optional(),
  taxPercent: z.number().min(0).max(100).optional(),
  taxRounding: z.enum(['half_up', 'half_even', 'down']).optional(),
  pricesIncludeTax: z.boolean().optional(),
}).strict();
type PlanInput = z.output<typeof planSchema>;

function refuse(err: unknown): never {
  if (err instanceof SellerProvisioningError) throw new CommandRefusal(err.message, err.status, err.code);
  if (err && typeof err === 'object' && 'status' in err && 'message' in err) {
    const e = err as { status: number; message: string; code?: string };
    throw new CommandRefusal(e.message, e.status, e.code || 'CONFLICT');
  }
  throw err;
}

// --------------------------------------------------------------------------- seller.provisionclient

const provisionInput = z.object({
  workspaceId: optionalNonempty,
  name: nonempty.max(100),
  currency: z.string().regex(/^[A-Za-z]{3}$/, 'currency must be a three-letter ISO currency code'),
  groupId: optionalNonempty,
  clientReference: z.string().trim().max(100).optional(),
}).strict();

export interface SellerProvisionResult {
  sellerWorkspaceId: string;
  workspace: { id: string; name: string; currency: string; uid: string; createdAt: string };
  groupId?: string;
  provisionedBySeller: Record<string, unknown>;
}

export const sellerProvisionClientCommand: CommandDefinition<typeof provisionInput, SellerProvisionResult> = {
  name: 'seller.provisionclient',
  input: provisionInput,
  roles: OWNERS,
  apiKeyScope: 'write:workspaces',
  async authorizeInput(ctx, input) {
    if (input.workspaceId && input.workspaceId !== ctx.workspaceId) {
      throw new CommandRefusal('Workspace mismatch', 403, 'WORKSPACE_SCOPE');
    }
  },
  async prepare(ctx, input) {
    if (!input.groupId) return;
    const group = (await ctx.db.collection('workspaceGroups').doc(input.groupId).get()).data();
    const problem = sellerGroupProblem(group, ctx.workspaceId, ctx.actor);
    if (problem) throw new CommandRefusal(problem, problem === 'Group not found' ? 404 : 403, problem === 'Group not found' ? 'NOT_FOUND' : 'FORBIDDEN');
  },
  async handler(ctx, tx, input) {
    if (input.workspaceId && input.workspaceId !== ctx.workspaceId) throw new CommandRefusal('Workspace mismatch', 403, 'WORKSPACE_SCOPE');
    const sellerWorkspace = (await tx.get(ctx.db.collection('workspaces').doc(ctx.workspaceId))).data();
    if (!sellerWorkspace) throw new CommandRefusal('Workspace not found', 404, 'WORKSPACE_NOT_FOUND');
    let groupIds: string[] | undefined;
    if (input.groupId) {
      const groupRef = ctx.db.collection('workspaceGroups').doc(input.groupId);
      const group = (await tx.get(groupRef)).data();
      const problem = sellerGroupProblem(group, ctx.workspaceId, ctx.actor);
      if (problem) throw new CommandRefusal(problem, problem === 'Group not found' ? 404 : 403, problem === 'Group not found' ? 'NOT_FOUND' : 'FORBIDDEN');
      groupIds = Array.isArray(group?.workspaceIds) ? [...group!.workspaceIds as string[]] : [];
    }
    let workspace: Record<string, unknown>;
    try {
      workspace = buildProvisionedClientWorkspace({
        sellerWorkspaceId: ctx.workspaceId,
        sellerUid: ctx.actor,
        ...(ctx.email ? { sellerEmail: ctx.email } : {}),
        ...(ctx.user.usedApiKeyId ? { keyId: ctx.user.usedApiKeyId } : {}),
        name: input.name,
        currency: input.currency,
        ...(input.groupId ? { groupId: input.groupId } : {}),
        ...(input.clientReference ? { clientReference: input.clientReference } : {}),
      });
    } catch (err) { refuse(err); }
    const id = String(workspace.id);
    const ref = ctx.db.collection('workspaces').doc(id);
    if ((await tx.get(ref)).exists) throw new CommandRefusal('Workspace ID already exists', 409, 'CONFLICT');
    // CR6: the seller plan's firm-client allowance now gates each new client book.
    await assertFirmClientCapacity(tx, ctx.db, ctx.workspaceId, sellerWorkspace as Record<string, unknown>, new Date());
    tx.create(ref, workspace);
    if (input.groupId && groupIds) {
      tx.update(ctx.db.collection('workspaceGroups').doc(input.groupId), { workspaceIds: [...groupIds, id], updatedAt: new Date().toISOString() });
    }
    const marker = workspace.provisionedBySeller as Record<string, unknown>;
    return {
      sellerWorkspaceId: ctx.workspaceId,
      workspace: {
        id, name: String(workspace.name), currency: String(workspace.currency), uid: String(workspace.uid), createdAt: String(workspace.createdAt),
      },
      ...(input.groupId ? { groupId: input.groupId } : {}),
      provisionedBySeller: marker,
    };
  },
  async preview(ctx, input) {
    let groupName = '';
    if (input.groupId) {
      const group = (await ctx.db.collection('workspaceGroups').doc(input.groupId).get()).data();
      const problem = sellerGroupProblem(group, ctx.workspaceId, ctx.actor);
      if (problem) throw new CommandRefusal(problem, problem === 'Group not found' ? 404 : 403, problem === 'Group not found' ? 'NOT_FOUND' : 'FORBIDDEN');
      groupName = String(group?.name || input.groupId);
    }
    return {
      title: 'Provision a client book (Path A)',
      lines: [
        `Create a new independent workspace “${input.name.trim()}” in ${input.currency.toUpperCase()}`,
        ...(input.groupId ? [`Add it to the group “${groupName}”`] : []),
        'You remain the owner. No plan, subscription, price or charge is created; no client user is created or invited.',
      ],
    };
  },
  audit(input, result) {
    return {
      action: 'SELLER_CLIENT_PROVISIONED',
      entityType: 'workspace',
      entityId: result.workspace.id,
      description: `Seller provisioned client book “${result.workspace.name}” (${result.workspace.currency})`,
      details: {
        sellerWorkspaceId: result.sellerWorkspaceId,
        groupId: result.groupId,
        currency: result.workspace.currency,
        clientReference: input.clientReference,
        keyId: result.provisionedBySeller.keyId,
        path: 'A',
      },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Provision a new independent client book for a seller (Path A), optionally inside a group the seller owns; do not use it to set a plan, price, charge or client user.',
    example: { name: 'Client Books Ltd', currency: 'USD', clientReference: 'client-001' },
    refusals: [
      { code: 'WORKSPACE_SCOPE', when: 'A workspace-scoped key names another workspace.', next: 'Use the key scoped to the seller workspace.' },
      { code: 'FORBIDDEN', when: 'The group is not owned by the caller or does not include the seller workspace.', next: 'Use your own group containing this workspace.' },
      { code: 'INVALID_INPUT', when: 'The name or currency is invalid.', next: 'Give a name of at least 2 characters and a three-letter currency.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner of the seller workspace.', next: 'Ask an owner.' },
      { code: 'FIRM_CLIENT_CAPACITY_EXCEEDED', when: 'The seller workspace already has its plan allowance of client books.', next: 'Upgrade the workspace plan in Settings → Billing & Plan, or remove a client book.' },
    ],
  },
};

// --------------------------------------------------------------------------- seller.saveplan

const savePlanInput = z.object({
  workspaceId: optionalNonempty,
  groupId: optionalNonempty,
  plan: planSchema,
  customerId: optionalNonempty,
  customerName: z.string().trim().max(200).optional(),
  autoRun: z.boolean().optional(),
}).strict();

export const sellerSavePlanCommand: CommandDefinition<typeof savePlanInput, { workspaceId: string; sellerBillingPlan: Record<string, unknown> }> = {
  name: 'seller.saveplan',
  input: savePlanInput,
  roles: OWNERS,
  apiKeyScope: 'write:workspaces',
  async authorizeInput(ctx, input) {
    if (input.workspaceId && input.workspaceId !== ctx.workspaceId) throw new CommandRefusal('Workspace mismatch', 403, 'WORKSPACE_SCOPE');
    const problem = sellerPlanProblem(input.plan);
    if (problem) throw new CommandRefusal(problem, 400, 'INVALID_INPUT');
  },
  async handler(ctx, tx, input) {
    const problem = sellerPlanProblem(input.plan);
    if (problem) throw new CommandRefusal(problem, 400, 'INVALID_INPUT');
    if (input.groupId) {
      const group = (await tx.get(ctx.db.collection('workspaceGroups').doc(input.groupId))).data();
      const groupProblem = sellerGroupProblem(group, ctx.workspaceId, ctx.actor);
      if (groupProblem) throw new CommandRefusal(groupProblem, groupProblem === 'Group not found' ? 404 : 403, groupProblem === 'Group not found' ? 'NOT_FOUND' : 'FORBIDDEN');
    }
    const ref = ctx.db.collection('workspaces').doc(ctx.workspaceId);
    const ws = (await tx.get(ref)).data();
    if (!ws) throw new CommandRefusal('Workspace not found', 404, 'WORKSPACE_NOT_FOUND');
    const now = new Date().toISOString();
    const settings = {
      plan: input.plan,
      ...(input.groupId ? { groupId: input.groupId } : {}),
      ...(input.customerId ? { customerId: input.customerId } : {}),
      ...(input.customerName ? { customerName: input.customerName } : {}),
      autoRun: Boolean(input.autoRun),
      updatedAt: now,
      updatedBy: ctx.actor,
    };
    tx.update(ref, { sellerBillingPlan: settings, updatedAt: now });
    return { workspaceId: ctx.workspaceId, sellerBillingPlan: settings };
  },
  async preview(_ctx, input) {
    return {
      title: 'Save your seller rate plan',
      lines: [
        `Currency: ${input.plan.currency.toUpperCase()}; rates are exactly what you entered`,
        `Daily metering: ${input.autoRun ? 'on for the previous month (creates metered snapshots only)' : 'off'}`,
        'No price is chosen for you; no invoice is charged or sent; no plan or subscription changes.',
      ],
    };
  },
  audit(input, result) {
    return {
      action: 'SELLER_BILLING_PLAN_SAVED',
      entityType: 'workspace',
      entityId: result.workspaceId,
      description: 'Seller saved a caller-supplied rate plan for metering',
      details: { plan: result.sellerBillingPlan.plan, autoRun: result.sellerBillingPlan.autoRun, groupId: result.sellerBillingPlan.groupId },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Save the seller’s own rate plan and optional daily metering setting on their workspace; do not use it to charge a client or change any platform plan.',
    example: { plan: { currency: 'USD', perBookMinor: 1000 }, autoRun: false },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The plan has no price, a negative amount, invalid tiers or an invalid tax percent.', next: 'Send non-negative whole minor-unit rates, increasing tiers ending with upTo: null, and tax 0–100.' },
      { code: 'FORBIDDEN', when: 'The group belongs to someone else or does not contain this workspace.', next: 'Use your own group containing this workspace.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner.', next: 'Ask an owner.' },
    ],
  },
};

// --------------------------------------------------------------------------- seller.meteringpreview

const meteringFields = {
  workspaceId: optionalNonempty,
  groupId: optionalNonempty,
  plan: planSchema,
  customerId: optionalNonempty,
  customerName: z.string().trim().max(200).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  currency: z.string().regex(/^[A-Za-z]{3}$/).optional(),
} as const;

const previewInput = z.object(meteringFields).strict();

export const sellerMeteringPreviewCommand: CommandDefinition<typeof previewInput, SellerMeteringPreview> = {
  name: 'seller.meteringpreview',
  input: previewInput,
  roles: OWNERS,
  apiKeyScope: 'write:workspaces',
  async authorizeInput(ctx, input) {
    if (input.workspaceId && input.workspaceId !== ctx.workspaceId) throw new CommandRefusal('Workspace mismatch', 403, 'WORKSPACE_SCOPE');
    const problem = sellerPlanProblem(input.plan);
    if (problem) throw new CommandRefusal(problem, 400, 'INVALID_INPUT');
  },
  async prepare(ctx, input) {
    try {
      return await previewSellerMetering(ctx.db, {
        sellerWorkspaceId: ctx.workspaceId, sellerUid: ctx.actor,
        plan: input.plan as PlanInput,
        ...(input.groupId ? { groupId: input.groupId } : {}),
        ...(input.customerId ? { customerId: input.customerId } : {}),
        ...(input.customerName ? { customerName: input.customerName } : {}),
        ...(input.date ? { date: input.date } : {}),
        ...(input.dueDate ? { dueDate: input.dueDate } : {}),
        ...(input.currency ? { currency: input.currency } : {}),
      });
    } catch (err) { refuse(err); }
  },
  async handler(ctx) {
    return ctx.prepared as SellerMeteringPreview;
  },
  async preview(ctx, input) {
    try {
      const p = await previewSellerMetering(ctx.db, {
        sellerWorkspaceId: ctx.workspaceId, sellerUid: ctx.actor, plan: input.plan as PlanInput,
        ...(input.groupId ? { groupId: input.groupId } : {}),
      });
      return {
        title: 'Preview seller metering',
        lines: [
          `${p.usage.independentBooks} independent book(s), ${p.usage.billableSeats} billable seat(s); Path B world values: ${p.usage.worldValues} (not billed)`,
          `${p.lines.length} charge line(s), subtotal ${p.subtotalMinor} minor units of ${p.currency}`,
          'Preview only: rates are yours; no invoice is saved, posted or charged.',
        ],
      };
    } catch (err) { refuse(err); }
  },
  audit() { return null; },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Preview seller usage and caller-supplied draft lines for the seller’s client books; do not use it to charge or save an invoice.',
    example: { plan: { currency: 'USD', perBookMinor: 1000 }, customerId: 'cust_1' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The plan has no price, invalid tiers or a bad currency/date.', next: 'Correct the plan fields; use a three-letter currency.' },
      { code: 'FORBIDDEN', when: 'The group is not yours or not scoped to this seller workspace.', next: 'Use your own group containing this workspace.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner.', next: 'Ask an owner.' },
    ],
  },
};

// --------------------------------------------------------------------------- seller.meteringrun

const runInput = z.object({
  ...meteringFields,
  period: z.string().regex(SELLER_BILLING_PERIOD, 'period must be YYYY-MM'),
  customerId: nonempty.max(200),
}).strict();

export const sellerMeteringRunCommand: CommandDefinition<typeof runInput, SellerMeteringRunOutcome> = {
  name: 'seller.meteringrun',
  input: runInput,
  roles: OWNERS,
  apiKeyScope: 'write:workspaces',
  async authorizeInput(ctx, input) {
    if (input.workspaceId && input.workspaceId !== ctx.workspaceId) throw new CommandRefusal('Workspace mismatch', 403, 'WORKSPACE_SCOPE');
    const problem = sellerPlanProblem(input.plan);
    if (problem) throw new CommandRefusal(problem, 400, 'INVALID_INPUT');
  },
  async prepare(ctx, input) {
    try {
      return await previewSellerMetering(ctx.db, {
        sellerWorkspaceId: ctx.workspaceId, sellerUid: ctx.actor,
        plan: input.plan as PlanInput,
        ...(input.groupId ? { groupId: input.groupId } : {}),
        ...(input.customerId ? { customerId: input.customerId } : {}),
        ...(input.customerName ? { customerName: input.customerName } : {}),
        ...(input.date ? { date: input.date } : {}),
        ...(input.dueDate ? { dueDate: input.dueDate } : {}),
        ...(input.currency ? { currency: input.currency } : {}),
      });
    } catch (err) { refuse(err); }
  },
  async handler(ctx, tx, input) {
    try {
      const { workspaceId: _ignored, ...rest } = input;
      return await saveSellerMeteringRunInTransaction(ctx.db, tx, {
        ...(rest as Omit<SellerMeteringRunInput, 'sellerWorkspaceId' | 'sellerUid'>),
        sellerWorkspaceId: ctx.workspaceId,
        sellerUid: ctx.actor,
        ...(ctx.email ? { actorEmail: ctx.email } : {}),
      }, ctx.prepared as SellerMeteringPreview);
    } catch (err) { refuse(err); }
  },
  async preview(ctx, input) {
    try {
      const p = await previewSellerMetering(ctx.db, {
        sellerWorkspaceId: ctx.workspaceId, sellerUid: ctx.actor, plan: input.plan as PlanInput,
        ...(input.groupId ? { groupId: input.groupId } : {}),
        ...(input.customerId ? { customerId: input.customerId } : {}),
        ...(input.customerName ? { customerName: input.customerName } : {}),
        ...(input.date ? { date: input.date } : {}),
        ...(input.dueDate ? { dueDate: input.dueDate } : {}),
      });
      return {
        title: `Save seller metering snapshot for ${input.period}`,
        lines: [
          `${p.usage.independentBooks} independent book(s), ${p.usage.billableSeats} billable seat(s)`,
          `Subtotal ${p.subtotalMinor} minor units of ${p.currency}; one snapshot per seller and period (retry returns the same snapshot)`,
          'No invoice is saved or sent and no money is charged.',
        ],
      };
    } catch (err) { refuse(err); }
  },
  audit(_input, result) {
    if (result.replayed) return null;
    return {
      action: 'SELLER_METERING_RUN_CREATED',
      entityType: SELLER_BILLING_RUNS,
      entityId: result.run.id,
      description: `Saved seller metering snapshot for ${result.run.period} (${result.run.usage.independentBooks} books, ${result.run.subtotalMinor} ${result.run.currency})`,
      details: {
        sellerWorkspaceId: result.run.sellerWorkspaceId, period: result.run.period, groupId: result.run.groupId,
        workspaceIds: result.run.workspaceIds, usage: result.run.usage, subtotalMinor: result.run.subtotalMinor,
        currency: result.run.currency, invoiceId: null, chargeStatus: 'not_charged',
      },
    };
  },
  inverse() { return null; },
  risk: 'normal',
  describe: {
    sentence: 'Save one durable seller metering snapshot (and unsaved draft) for a seller workspace and month using the caller’s own rates; do not use it to save/send an invoice or charge a client.',
    example: { period: '2026-11', plan: { currency: 'USD', perBookMinor: 1000 }, customerId: 'cust_1' },
    refusals: [
      { code: 'INVALID_INPUT', when: 'The period is not YYYY-MM, the plan is invalid or no currency matches.', next: 'Send a valid period, plan and customer id.' },
      { code: 'FORBIDDEN', when: 'The group is not yours or does not contain this workspace.', next: 'Use your own group containing this workspace.' },
      { code: 'ROLE_REQUIRED', when: 'The caller is not an owner.', next: 'Ask an owner.' },
    ],
  },
};

export const SELLER_BILLING_COMMANDS = [
  sellerProvisionClientCommand,
  sellerSavePlanCommand,
  sellerMeteringPreviewCommand,
  sellerMeteringRunCommand,
] as const;
