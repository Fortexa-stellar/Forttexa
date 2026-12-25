import { NextRequest } from "next/server";

import { requireAuth } from "@/lib/auth/require-auth";
import { jsonWithRequestContext } from "@/lib/observability/http";
import { getRequestLogContext, logError, logInfo, logWarn } from "@/lib/observability/logger";
import { consumeRateLimit, rateLimitHeaders } from "@/lib/security/rate-limit";
import { evaluateScenarioCatalogAgainstActivePolicy } from "@/lib/scenarios/evaluate";

export async function GET(request: NextRequest) {
  const startedAtMs = Date.now();
  const context = getRequestLogContext(request, "/api/scenarios/compare");
  const auth = requireAuth(request, { allowedRoles: ["operator"] });

  if (!auth.ok) {
    logWarn("Scenario compare unauthorized", context);
    return auth.response;
  }

  const rate = await consumeRateLimit(request, {
    key: "scenario-compare",
    limit: 20,
    windowMs: 60_000,
  });

  if (!rate.ok) {
    logWarn("Scenario compare rate limited", {
      ...context,
      userId: auth.session.userId,
    });
    return jsonWithRequestContext(request, {
      route: "/api/scenarios/compare",
      startedAtMs,
      status: 429,
      body: { error: "Rate limit exceeded for scenario compare endpoint." },
      headers: rateLimitHeaders(rate),
    });
  }

  try {
    const comparison = await evaluateScenarioCatalogAgainstActivePolicy();

    logInfo("Scenario comparison evaluated", {
      ...context,
      userId: auth.session.userId,
      policyVersion: comparison.policyVersion,
      total: comparison.evaluations.length,
      changed: comparison.evaluations.filter((e) => e.changed).length,
    });

    return jsonWithRequestContext(request, {
      route: "/api/scenarios/compare",
      startedAtMs,
      status: 200,
      body: comparison,
      headers: rateLimitHeaders(rate),
    });
  } catch (error) {
    logError("Scenario compare internal error", {
      ...context,
      userId: auth.session.userId,
      detail: error instanceof Error ? error.message : "unknown",
    });
    return jsonWithRequestContext(request, {
      route: "/api/scenarios/compare",
      startedAtMs,
      status: 500,
      body: {
        error: error instanceof Error ? error.message : "Failed to compare scenarios.",
      },
      headers: rateLimitHeaders(rate),
    });
  }
}
