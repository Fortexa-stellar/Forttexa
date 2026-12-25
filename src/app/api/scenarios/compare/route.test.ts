import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/storage/paths", async () => {
  const actual = await vi.importActual<typeof import("@/lib/storage/paths")>("@/lib/storage/paths");
  const dir = `/tmp/fortexa-compare-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return {
    ...actual,
    getFortexaStoreDir: () => dir,
    getFortexaStorePath: (fileName: string) => path.join(dir, fileName),
    resolveContainedStorePath: (fileName: string) => actual.resolveContainedStorePath(fileName, dir),
  };
});

import { AUTH_COOKIE_KEY, createSessionToken } from "@/lib/auth/session";
import { GET } from "@/app/api/scenarios/compare/route";
import { getPolicyConfig, updatePolicyConfig } from "@/lib/storage/policy-store";
import { defaultPolicyConfig } from "@/lib/policy/engine";
import type { ScenarioPackComparison } from "@/lib/scenarios/evaluate";

const USER_ID = "compare-route-user";

function operatorCookie() {
  process.env.FORTEXA_AUTH_SECRET = "compare-route-secret";
  const token = createSessionToken({
    email: "operator@fortexa.local",
    role: "operator",
    userId: USER_ID,
    expiresInSeconds: 120,
  });

  return `${AUTH_COOKIE_KEY}=${token}`;
}

describe("/api/scenarios/compare route", () => {
  it("returns 401 when unauthenticated", async () => {
    const request = new NextRequest("http://localhost/api/scenarios/compare");

    const response = await GET(request);
    expect(response.status).toBe(401);
  });

  it("returns 403 for viewer role", async () => {
    process.env.FORTEXA_AUTH_SECRET = "compare-route-secret";
    const viewerToken = createSessionToken({
      email: "viewer@fortexa.local",
      role: "viewer",
      userId: "compare-viewer-id",
      expiresInSeconds: 120,
    });
    const viewerCookie = `${AUTH_COOKIE_KEY}=${viewerToken}`;

    const request = new NextRequest("http://localhost/api/scenarios/compare", {
      headers: { cookie: viewerCookie },
    });

    const response = await GET(request);
    expect(response.status).toBe(403);
  });

  it("returns policy version with results joined by scenario id", async () => {
    await updatePolicyConfig(defaultPolicyConfig, USER_ID);

    const request = new NextRequest("http://localhost/api/scenarios/compare", {
      method: "GET",
      headers: { cookie: operatorCookie() },
    });

    const response = await GET(request);
    expect(response.status).toBe(200);

    const payload = (await response.json()) as ScenarioPackComparison;
    expect(typeof payload.policyVersion).toBe("number");
    expect(payload.policyVersion).toBeGreaterThanOrEqual(1);
    expect(payload.evaluations.length).toBeGreaterThan(0);

    for (const entry of payload.evaluations) {
      expect(entry.scenario.id).toBeDefined();
      expect(entry.expected).toBeDefined();
      expect(entry.demo).toBeDefined();
      expect(entry.active).toBeDefined();
      expect(Array.isArray(entry.demoRuleCodes)).toBe(true);
      expect(Array.isArray(entry.activeRuleCodes)).toBe(true);
      expect(Array.isArray(entry.changedRuleCodes)).toBe(true);
      expect(typeof entry.changed).toBe("boolean");
      expect(typeof entry.fallback).toBe("boolean");
    }
  });

  it("reports changed rule codes for scenarios that differ under active policy", async () => {
    // Lower per-tx cap to force changes.
    const strictPolicy = { ...defaultPolicyConfig, perTxCapXLM: 5 };
    await updatePolicyConfig(strictPolicy, USER_ID);

    const request = new NextRequest("http://localhost/api/scenarios/compare", {
      method: "GET",
      headers: { cookie: operatorCookie() },
    });

    const response = await GET(request);
    expect(response.status).toBe(200);

    const payload = (await response.json()) as ScenarioPackComparison;
    expect(typeof payload.policyVersion).toBe("number");
    expect(payload.policyVersion).toBeGreaterThanOrEqual(1);

    const changed = payload.evaluations.filter((e) => e.changed);
    expect(changed.length).toBeGreaterThan(0);

    for (const entry of changed) {
      expect(entry.changedRuleCodes.length).toBeGreaterThan(0);
    }
  });
});
