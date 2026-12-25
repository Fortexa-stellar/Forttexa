import { describe, expect, it } from "vitest";

import type { MetricsResponse } from "./ops-dashboard";
import { getSlowRoutesRanking } from "@/lib/observability/metrics";

// Minimal mock metrics response with no slow routes (below min sample threshold).
const emptyMetrics: MetricsResponse = {
  service: "fortexa",
  timestamp: "2026-12-20T00:00:00.000Z",
  totals: { totalCount: 0, errorCount: 0, errorRate: 0 },
  counters: { allow: 0, deny: 0, rateLimit: 0, submitFailures: 0 },
  routes: [
    {
      route: "/api/decision",
      method: "POST",
      totalCount: 3,
      errorCount: 0,
      errorRate: 0,
      avgDurationMs: 10,
      p95DurationMs: 12,
      lastStatusCode: 200,
      lastSeenAt: "2026-12-20T00:00:00.000Z",
    },
  ],
  slowRoutes: [],
};

// Metrics with slow routes that meet the minimum sample threshold.
const rankedMetrics: MetricsResponse = {
  service: "fortexa",
  timestamp: "2026-12-20T00:00:00.000Z",
  totals: { totalCount: 100, errorCount: 5, errorRate: 0.05 },
  counters: { allow: 80, deny: 15, rateLimit: 3, submitFailures: 2 },
  routes: [
    {
      route: "/api/decision",
      method: "POST",
      totalCount: 10,
      errorCount: 2,
      errorRate: 0.2,
      avgDurationMs: 250,
      p95DurationMs: 500,
      lastStatusCode: 200,
      lastSeenAt: "2026-12-20T00:00:00.000Z",
    },
    {
      route: "/api/policy",
      method: "GET",
      totalCount: 8,
      errorCount: 1,
      errorRate: 0.125,
      avgDurationMs: 180,
      p95DurationMs: 350,
      lastStatusCode: 200,
      lastSeenAt: "2026-12-20T00:00:00.000Z",
    },
  ],
  slowRoutes: [
    {
      route: "/api/decision",
      method: "POST",
      p95DurationMs: 500,
      avgDurationMs: 250,
      totalCount: 10,
      rank: 1,
    },
    {
      route: "/api/policy",
      method: "GET",
      p95DurationMs: 350,
      avgDurationMs: 180,
      totalCount: 8,
      rank: 2,
    },
  ],
};

describe("OpsDashboard Slow Routes empty-to-ranked transition", () => {
  it("shows empty slowRoutes when no routes meet the minimum sample threshold", () => {
    const ranking = getSlowRoutesRanking(emptyMetrics.routes);
    expect(ranking).toEqual([]);
    expect(emptyMetrics.slowRoutes).toEqual([]);
  });

  it("shows ranked slow routes when samples meet the threshold", () => {
    const ranking = getSlowRoutesRanking(rankedMetrics.routes);
    expect(ranking.length).toBe(2);
    expect(ranking[0].rank).toBe(1);
    expect(ranking[0].route).toBe("/api/decision");
    expect(ranking[1].rank).toBe(2);
    expect(ranking[1].route).toBe("/api/policy");
  });

  it("transitions from empty to ranked when metrics are provided", () => {
    // Start with no samples - empty ranking.
    const emptyRanking = getSlowRoutesRanking(emptyMetrics.routes);
    expect(emptyRanking).toHaveLength(0);

    // After samples are collected - ranked results.
    const rankedRanking = getSlowRoutesRanking(rankedMetrics.routes);
    expect(rankedRanking).toHaveLength(2);
    expect(rankedRanking[0].p95DurationMs).toBeGreaterThan(
      rankedRanking[1].p95DurationMs,
    );
  });
});
