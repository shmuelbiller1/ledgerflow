import type express from "express";
import { registerStripeWebhookRoutes } from "./stripeWebhookRoutes.ts";
import { registerPlaidWebhookRoutes } from "./plaidWebhookRoutes.ts";
import { registerInboundWebhookGatewayRoutes } from "./inboundWebhookGatewayRoutes.ts";
import { registerEmailInboxWebhookRoutes } from "../../areas/email/server/emailInboxRoutes.ts";

/** Webhooks signed over the raw body (Stripe, Plaid AU-1, INT-1 gateway): registered before the JSON parser. */
export function registerWebhookRoutes(app: express.Express, ctx: Parameters<typeof registerStripeWebhookRoutes>[1]): void {
  registerStripeWebhookRoutes(app, ctx);
  registerPlaidWebhookRoutes(app);
  // K-35 first: the gateway's /api/webhooks/:provider catch-all would otherwise claim "resend-inbound".
  registerEmailInboxWebhookRoutes(app); // Resend "email received" notices, Svix-signed over the raw body
  registerInboundWebhookGatewayRoutes(app);
}
