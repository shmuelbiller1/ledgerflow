import { trainClassifierWithWorkspaceData } from '../services/classifierTraining';
import { brainRateLimiter } from "../middleware/rateLimiters";
import { errorMessage, requestUser } from "../auth/requestUser";
import { sendError, authorizeWorkspace } from "../http/serverKit";
import { chargeUsageAndTrace } from "../services/usageBilling";
import type { AuthenticatedRequest, ServerContext } from "../http/serverKit";
import { apiAuthenticate } from "../auth/apiAuthenticate";
import express from "express";
import { BayesianClassifier } from "../../lib/algorithms";
import { getDb } from "../db/firestore";

/** Routes moved out of server.ts (F-01), registered in the same place and order. */
export function registerBrainRoutes(app: express.Express, _ctx: ServerContext): void {
  // This legacy analysis endpoint used Gemini directly, bypassing configured models and metering.
  app.post("/api/v1/brain/analyze", apiAuthenticate, brainRateLimiter, async (req: express.Request, res: express.Response) => {
    try {
      const workspaceId = (req.body.workspaceId as string) || requestUser(req).developerWorkspaceId;
      if (!workspaceId) return sendError(res, "Missing workspaceId parameters", 400);
      await authorizeWorkspace(req as AuthenticatedRequest, workspaceId);
      return res.status(503).json({ status: 'error', code: 'LEGACY_AI_UNAVAILABLE', message: 'This legacy AI feature is unavailable while it is migrated to the configured provider. No credits were charged.' });
    } catch (err) {
      return sendError(res, errorMessage(err), 403);
    }
  });

  app.post("/api/v1/brain/classify", apiAuthenticate, brainRateLimiter, async (req: express.Request, res: express.Response) => {
    try {
      const workspaceId = (req.body.workspaceId as string) || requestUser(req).developerWorkspaceId;
      if (!workspaceId) return sendError(res, "Missing workspaceId parameters", 400);

      const authReq = req as AuthenticatedRequest;
      await authorizeWorkspace(authReq, workspaceId);

      const { description, targetFeatures } = req.body;
      if (!description) {
        return sendError(res, "Missing transaction description to classify.", 400);
      }

      const activeApiKeyId = requestUser(req)?.usedApiKeyId || "human_web_console";
      const classifyStartedAt = performance.now();
      const classifier = new BayesianClassifier();
      let trainedCount = await trainClassifierWithWorkspaceData(classifier, workspaceId, activeApiKeyId);

      // Also support custom manual weights if passed
      if (targetFeatures && Array.isArray(targetFeatures)) {
        targetFeatures.forEach((item) => {
          if (item.text && item.category) {
            classifier.train(item.text, item.category, 3.0);
            trainedCount++;
          }
        });
      }

      const prediction = classifier.classify(description);

      // Programmatically record compute billing for the workspace on classify
      const baseWeight = 2; // 2 credits per classification
      const baseCents = 2;  // 2 cents charged per single class request
      try {
        await chargeUsageAndTrace({
          db: getDb(),
          workspaceId,
          baseWeight,
          baseCents,
          isCustomKeyUsed: false,
          uid: (req as AuthenticatedRequest).user.uid,
          userEmail: (req as AuthenticatedRequest).user.email,
          trace: {
            algorithmName: 'ALGO_CLASSIFIER_BAYESIAN_SINGLE',
            complexityFormat: 'O(V*C)',
            executionTimeMs: Math.round(performance.now() - classifyStartedAt),
          },
        });
      } catch (billingErr) {
        console.error("[Classifier Billing Trace Bypassed]: ", billingErr);
      }

      res.status(200).json({
        status: "success",
        trainedModelCount: trainedCount,
        queryDescription: description,
        prediction: prediction ? {
          category: prediction.category,
          confidence: Number.parseFloat(prediction.confidence.toFixed(4)),
          label: prediction.category.toUpperCase().replace(/\s+/g, "_")
        } : {
          category: "Uncategorized/Suspense",
          confidence: 0.50,
          label: "UNCATEGORIZED_SUSPENSE"
        }
      });
    } catch (err) {
      sendError(res, errorMessage(err), 500);
    }
  });
}
