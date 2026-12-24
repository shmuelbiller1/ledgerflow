import { BRAND_NAME } from '../config/brand';
import { appShared } from '../locales/areas/app-shared';
import { PLAN_AI_CREDITS } from './aiCredits';
/**
 * The one plan table. The public pricing page, Settings → Billing & Plan, the admin policy dialog,
 * the server's plan capacity meters and Stripe checkout all read from here, so a price or meter is
 * changed in one place.
 *
 * Strategy 7: Ledger entries are unlimited on every plan so bank feeds and automation are never
 * penalized. Plans meter what scales with customer value: companies/entities, accounting-firm
 * client books, monthly processed payment volume, team seats, and storage. Ordinary dimension
 * values (a branch, a vehicle, a project …) are not billing units.
 */
export type PlanId = 'free' | 'growth' | 'pro' | 'enterprise';

export interface PlanLimits {
  /** Unlimited (`null`) on standard plans so usage and automation are never penalized. */
  transactions: number | null;
  /** Included legal entities / workspaces in a group. */
  entities: number;
  /** Included client books for accounting firms & bookkeepers. */
  firmClients: number;
  /** Included monthly online invoice & vendor payout volume in cents. */
  paymentVolumeCents: number;
  /** Included outbound document/reminder emails per workspace per UTC month. */
  emailsPerMonth: number;
  /** Platform fee in basis points on card payments (ACH capped separately). */
  platformFeeBps: number;
  /** Whether the Owner Advisor (learned days-to-pay, hiring what-if, safe-cash runway) is included. */
  ownerAdvisorIncluded: boolean;
  seats: number;
  storageMb: number;
  /**
   * SBX-2 Part 7: the in-app assistant per calendar month (UTC). Turns that call a model count; answers
   * the books give exactly without a model (code and cache) do not. The spend cap is in US cents of model
   * cost (src/lib/ai/modelPricing.ts). Defaults until the owner sets them (docs/FOR_YOU.md).
   */
  assistantModelTurnsPerMonth: number;
  assistantCentsPerMonth: number;
}

export interface PlanAddOnPricing {
  extraEntityMonthlyUsd: number;
  extraFirmClientMonthlyUsd: number;
  ownerAdvisorMonthlyUsd: number;
}

/** Legacy reference values, not purchasable offers. Retained for compatibility pending owner policy. */
export const PLAN_ADD_ON_PRICING: PlanAddOnPricing = {
  extraEntityMonthlyUsd: 39,
  extraFirmClientMonthlyUsd: 19,
  ownerAdvisorMonthlyUsd: 29,
};

export interface Plan {
  id: PlanId;
  name: string;
  monthlyUsd: number;
  description: string;
  limits: PlanLimits;
  features: string[];
  recommended?: boolean;
}

/** The AI a plan includes each month, from the same two limits the server holds it to. */
const aiEachMonth = (id: PlanId, answers: number) =>
  appShared.t('plans.aiEachMonth', { credits: PLAN_AI_CREDITS[id].toLocaleString('en-US'), answers: answers.toLocaleString('en-US') });

/** Sets of books, people, storage and AI credits are the owner's final table (22 Dec 2026, #1423). */
export const PLANS: Plan[] = [
  {
    id: 'free', get name() { return appShared.t('plans.free'); }, monthlyUsd: 0,
    get description() { return appShared.t('plans.tryingSoloBooksUnlimitedEntries', { product: BRAND_NAME }); },
    limits: {
      transactions: null,
      entities: 2,
      firmClients: 1,
      paymentVolumeCents: 1_000_000,
      emailsPerMonth: 50,
      platformFeeBps: 50,
      ownerAdvisorIncluded: false,
      seats: 1,
      storageMb: 500,
      assistantModelTurnsPerMonth: 50,
      assistantCentsPerMonth: 25,
    },
    get features() { return [
      appShared.t('plans.feature.free1'),
      appShared.t('plans.feature.free2'),
      appShared.t('plans.feature.free3'),
      appShared.t('plans.feature.free4'),
      aiEachMonth('free', this.limits.assistantModelTurnsPerMonth),
    ]; },
  },
  {
    id: 'growth', get name() { return appShared.t('plans.growth'); }, monthlyUsd: 29,
    get description() { return appShared.t('plans.activeBusinessesGrowingTeamsBoutique'); },
    limits: {
      transactions: null,
      entities: 10,
      firmClients: 5,
      paymentVolumeCents: 5_000_000,
      emailsPerMonth: 500,
      platformFeeBps: 35,
      ownerAdvisorIncluded: false,
      seats: 5,
      storageMb: 5000,
      assistantModelTurnsPerMonth: 1_000,
      assistantCentsPerMonth: 500,
    },
    get features() { return [
      appShared.t('plans.feature.growth1'),
      appShared.t('plans.feature.growth2'),
      appShared.t('plans.feature.growth3'),
      appShared.t('plans.feature.growth4'),
      aiEachMonth('growth', this.limits.assistantModelTurnsPerMonth),
    ]; },
  },
  {
    id: 'pro', get name() { return appShared.t('plans.pro'); }, monthlyUsd: 99, recommended: true,
    get description() { return appShared.t('plans.groupsCompaniesMultiBranchBusinesses'); },
    limits: {
      transactions: null,
      entities: 50,
      firmClients: 25,
      paymentVolumeCents: 25_000_000,
      emailsPerMonth: 2_500,
      platformFeeBps: 20,
      ownerAdvisorIncluded: true,
      seats: 25,
      storageMb: 25000,
      assistantModelTurnsPerMonth: 5_000,
      assistantCentsPerMonth: 2_500,
    },
    get features() { return [
      appShared.t('plans.feature.pro1'),
      appShared.t('plans.feature.pro2'),
      appShared.t('plans.feature.pro3'),
      appShared.t('plans.feature.pro4'),
      aiEachMonth('pro', this.limits.assistantModelTurnsPerMonth),
    ]; },
  },
  {
    id: 'enterprise', get name() { return appShared.t('plans.enterprise'); }, monthlyUsd: 299,
    get description() { return appShared.t('plans.consolidatedGroupsCpaFirmsLarge'); },
    limits: {
      transactions: null,
      entities: 250,
      firmClients: 250,
      paymentVolumeCents: 250_000_000,
      emailsPerMonth: 10_000,
      platformFeeBps: 10,
      ownerAdvisorIncluded: true,
      seats: 100,
      storageMb: 100000,
      assistantModelTurnsPerMonth: 25_000,
      assistantCentsPerMonth: 7_500,
    },
    get features() { return [
      appShared.t('plans.feature.enterprise1'),
      appShared.t('plans.feature.enterprise2'),
      appShared.t('plans.feature.enterprise3'),
      appShared.t('plans.feature.enterprise4'),
      aiEachMonth('enterprise', this.limits.assistantModelTurnsPerMonth),
    ]; },
  },
];

/** Older stored names map onto the table ('sandbox' was the free plan's earlier name). */
export function planFor(id: string | undefined | null): Plan {
  const key = String(id || 'free').toLowerCase();
  const alias: Record<string, PlanId> = { sandbox: 'free', starter: 'free', professional: 'pro' };
  return PLANS.find(p => p.id === (alias[key] || key)) || PLANS[0];
}

/**
 * The one seat-limit rule (#1335 B7, CR5): an explicit `maxSeats` on the workspace wins, else the
 * plan's seats (Free 1, Growth 5, Pro 25, Enterprise 100). Both the invitation command
 * (`workspaceAdmin.ts`) and the customer billing status endpoint resolve through this, so the screen
 * reports exactly the limit the server would hold an invitation to — never a different number from a
 * different rule.
 */
export function seatLimitFor(plan: string | undefined | null, maxSeats?: unknown): number {
  return Number(maxSeats) || planFor(plan).limits.seats;
}
