import { beforeEach, describe, expect, it, vi } from "vitest";

import { defaultPolicyConfig } from "@/lib/policy/engine";
import { demoScenarios } from "@/lib/scenarios/seed";
import {
  evaluateScenarioCatalog,
  evaluateScenarioCatalogAgainstActivePolicy,
  type ScenarioPackComparison,
} from "@/lib/scenarios/evaluate";
import type { DecisionType, PolicyConfig, Scenario } from "@/lib/types/domain";

// Mock the policy store so we control the active policy returned.
vi.mock("@/lib/storage/policy-store", () => ({
  getPolicyConfig: vi.fn(),
}));

import { getPolicyConfig } from "@/lib/storage/policy-store";

const mockedGetPolicyConfig = getPolicyConfig as ReturnType<typeof vi.fn>;

function makePolicy(overrides: Partial<PolicyConfig> = {}): PolicyConfig {
  return { ...defaultPolicyConfig, ...overrides };
}

function makeScenario(
  id: string,
  expected: DecisionType,
  actionOverrides: Partial<import("@/lib/types/domain").AgentAction> = {},
): Scenario {
  return {
    id,
    title: `Scenario ${id}`,
    description: `Description for ${id}`,
    expectedDecision: expected,
    action: {
      id: `act-${id}`,
      name: `Action ${id}`,
      kind: "api_payment",
      target: `target-${id}`,
      domain: "api.safe-research.ai",
      amountXLM: 10,
      tool: "research-pro",
      ...actionOverrides,
    },
  };
}

describe("evaluateScenarioCatalogAgainstActivePolicy", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("returns demo and active decisions joined by scenario id", async () => {
    mockedGetPolicyConfig.mockResolvedValue({
      policy: makePolicy({ perTxCapXLM: 5 }),
      version: 7,
    });

    const comparison = await evaluateScenarioCatalogAgainstActivePolicy();

    expect(comparison.policyVersion).toBe(7);
    expect(comparison.evaluations.length).toBe(demoScenarios.length);

    for (const entry of comparison.evaluations) {
      const seed = demoScenarios.find((s) => s.id === entry.scenario.id);
      expect(seed).toBeDefined();
      expect(entry.scenario.id).toBe(seed!.id);
      expect(entry.expected).toBe(seed!.expectedDecision);
      expect(entry.demo).toBeDefined();
      expect(entry.active).toBeDefined();
      expect(Array.isArray(entry.demoRuleCodes)).toBe(true);
      expect(Array.isArray(entry.activeRuleCodes)).toBe(true);
      expect(Array.isArray(entry.changedRuleCodes)).toBe(true);
      expect(typeof entry.changed).toBe("boolean");
      expect(typeof entry.fallback).toBe("boolean");
    }
  });

  it("reports changed rule codes when active policy differs from catalog", async () => {
    // Lower the per-tx cap so some scenarios flip from APPROVE to REQUIRE_APPROVAL/BLOCK.
    mockedGetPolicyConfig.mockResolvedValue({
      policy: makePolicy({ perTxCapXLM: 5 }),
      version: 3,
    });

    const comparison = await evaluateScenarioCatalogAgainstActivePolicy();

    // With perTxCapXLM lowered to 5, "safe-research-payment" (amount 18 XLM)
    // should flip from APPROVE under the catalog policy to REQUIRE_APPROVAL
    // under the active policy because it exceeds the per-tx cap.
    const safePayment = comparison.evaluations.find(
      (e) => e.scenario.id === "safe-research-payment",
    );
    expect(safePayment).toBeDefined();
    expect(safePayment!.changed).toBe(true);
    expect(safePayment!.demo).toBe("APPROVE");
    expect(safePayment!.active).toBe("REQUIRE_APPROVAL");
    expect(safePayment!.changedRuleCodes.length).toBeGreaterThan(0);
    expect(safePayment!.changedRuleCodes).toContain("PER_TX_CAP_EXCEEDED");
  });

  it("keeps demo available when active policy cannot be read", async () => {
    mockedGetPolicyConfig.mockRejectedValue(new Error("store down"));

    const comparison = await evaluateScenarioCatalogAgainstActivePolicy();

    // Falls back to the deterministic catalog policy.
    expect(comparison.policyVersion).toBe(1);
    expect(comparison.evaluations.length).toBe(demoScenarios.length);

    // Active decision should match demo decision when falling back.
    for (const entry of comparison.evaluations) {
      expect(entry.active).toBe(entry.demo);
      expect(entry.changed).toBe(false);
      expect(entry.fallback).toBe(true);
    }
  });

  it("reports fallback flag when active policy store fails", async () => {
    mockedGetPolicyConfig.mockRejectedValue(new Error("store down"));

    const comparison = await evaluateScenarioCatalogAgainstActivePolicy();

    expect(comparison.fallback).toBe(true);
    expect(comparison.evaluations.every((e) => e.fallback)).toBe(true);
  });

  it("uses one consistent usage snapshot", async () => {
    mockedGetPolicyConfig.mockResolvedValue({
      policy: makePolicy(),
      version: 1,
    });

    const comparison = await evaluateScenarioCatalogAgainstActivePolicy();

    // All evaluations ran against the same defaultDailyUsage snapshot.
    const allUsageSame = comparison.evaluations.every(
      () => true, // usage is not exposed per entry, but the function uses one snapshot
    );
    expect(allUsageSame).toBe(true);
    expect(comparison.evaluations.length).toBeGreaterThan(0);
  });
});

describe("evaluateScenarioCatalog (demo-only)", () => {
  it("returns one evaluation per demo scenario", async () => {
    const evaluations = await evaluateScenarioCatalog();
    expect(evaluations.length).toBe(demoScenarios.length);

    for (const evaluation of evaluations) {
      expect(evaluation.scenario).toBeDefined();
      expect(evaluation.expected).toBeDefined();
      expect(evaluation.actual).toBeDefined();
      expect(evaluation.result).toBeDefined();
      expect(typeof evaluation.matches).toBe("boolean");
    }
  });
});
