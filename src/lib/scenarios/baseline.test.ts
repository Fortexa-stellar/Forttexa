import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  buildScenarioBaseline,
  compareScenarioBaseline,
  formatScenarioDriftReport,
  parseScenarioBaseline,
  parseScenarioDriftArgs,
  serializeScenarioBaseline,
  type ScenarioBaseline,
} from "@/lib/scenarios/baseline";
import {
  evaluateScenarioCatalog,
  type ScenarioEvaluation,
  type SeedScenarioInput,
} from "@/lib/scenarios/evaluate";
import { demoScenarios } from "@/lib/scenarios/seed";
import type { DecisionType } from "@/lib/types/domain";

function evaluation(id: string, expected: DecisionType, actual: DecisionType): ScenarioEvaluation {
  const scenario = demoScenarios[0]!;
  return {
    scenario: { ...scenario, id },
    expected,
    actual,
    result: {} as ScenarioEvaluation["result"],
    matches: expected === actual,
  };
}

function seed(id: string, expectedDecision?: DecisionType): SeedScenarioInput {
  return { ...demoScenarios[0]!, id, expectedDecision };
}

const baseline: ScenarioBaseline = {
  version: 1,
  entries: [
    { id: "a", expected: "APPROVE", observed: "APPROVE" },
    { id: "b", expected: "BLOCK", observed: "BLOCK" },
    { id: "gone", expected: "WARN", observed: "WARN" },
  ],
};

describe("scenario expectation baseline", () => {
  it("committed baseline matches the current catalog with no drift", async () => {
    const path = resolve(
      fileURLToPath(new URL("./scenario-baseline.json", import.meta.url)),
    );
    const committed = parseScenarioBaseline(readFileSync(path, "utf8"));
    const evaluations = await evaluateScenarioCatalog();
    const report = compareScenarioBaseline({
      baseline: committed,
      scenarios: demoScenarios,
      evaluations,
    });
    expect(report.exitStatus).toBe(0);
    expect(report.unchanged).toBe(demoScenarios.length);
    expect(serializeScenarioBaseline(buildScenarioBaseline(evaluations))).toBe(
      readFileSync(path, "utf8"),
    );
  });

  it("separates changed expectations from evaluation regressions", () => {
    const report = compareScenarioBaseline({
      baseline,
      scenarios: [seed("a", "WARN"), seed("b", "BLOCK")],
      evaluations: [evaluation("a", "WARN", "WARN"), evaluation("b", "BLOCK", "APPROVE")],
    });
    expect(report.changedExpectations).toEqual([
      { id: "a", baselineExpected: "APPROVE", currentExpected: "WARN", observed: "WARN" },
    ]);
    expect(report.regressions).toEqual([
      { id: "b", expected: "BLOCK", baselineObserved: "BLOCK", observed: "APPROVE" },
    ]);
    expect(report.missing).toEqual(["gone"]);
    expect(report.exitStatus).toBe(1);
    expect(formatScenarioDriftReport(report)).toContain("evaluation regressions: 1");
  });

  it("reports added, duplicate and missing-expectation cases", () => {
    const report = compareScenarioBaseline({
      baseline,
      scenarios: [seed("a", "APPROVE"), seed("a", "APPROVE"), seed("new"), seed("b", "BLOCK")],
      evaluations: [
        evaluation("a", "APPROVE", "APPROVE"),
        evaluation("new", "APPROVE", "APPROVE"),
        evaluation("b", "BLOCK", "BLOCK"),
      ],
    });
    expect(report.added).toEqual(["new"]);
    expect(report.duplicates).toEqual(["a"]);
    expect(report.missingExpectations).toEqual(["new"]);
    expect(report.exitStatus).toBe(1);
  });

  it("rejects malformed baselines", () => {
    expect(() => parseScenarioBaseline("nope")).toThrow("not valid JSON");
    expect(() => parseScenarioBaseline('{"version":2,"entries":[]}')).toThrow("version");
    expect(() =>
      parseScenarioBaseline('{"version":1,"entries":[{"id":"a","expected":"MAYBE","observed":"WARN"}]}'),
    ).toThrow("expected and observed");
  });

  it("is read-only by default; writing requires the explicit flag", () => {
    expect(parseScenarioDriftArgs([])).toEqual({ format: "text", writeBaseline: false });
    expect(parseScenarioDriftArgs(["--format", "json"])).toEqual({
      format: "json",
      writeBaseline: false,
    });
    expect(parseScenarioDriftArgs(["--write-baseline"]).writeBaseline).toBe(true);
    expect(() => parseScenarioDriftArgs(["--write"])).toThrow("Unknown argument");
  });
});
