import type { ScenarioEvaluation, SeedScenarioInput } from "@/lib/scenarios/evaluate";
import type { DecisionType } from "@/lib/types/domain";

/**
 * Versioned scenario expectation baseline (#130).
 *
 * The baseline records, per scenario id, the expectation declared in the
 * seed and the decision the evaluator observed when the baseline was
 * written. Comparing a fresh catalog evaluation against it separates an
 * intentional expectation change (seed edited) from an evaluation
 * regression (engine output moved while the expectation stayed put).
 */

export const SCENARIO_BASELINE_VERSION = 1;
export const DECISION_TYPES: readonly DecisionType[] = [
  "APPROVE",
  "WARN",
  "REQUIRE_APPROVAL",
  "BLOCK",
];

export interface ScenarioBaselineEntry {
  id: string;
  expected: DecisionType;
  observed: DecisionType;
}

export interface ScenarioBaseline {
  version: typeof SCENARIO_BASELINE_VERSION;
  entries: ScenarioBaselineEntry[];
}

export interface ScenarioDriftReport {
  version: typeof SCENARIO_BASELINE_VERSION;
  /** Ids in the catalog but not in the baseline. */
  added: string[];
  /** Ids in the baseline but no longer in the catalog. */
  missing: string[];
  /** Ids appearing more than once in the catalog or the baseline. */
  duplicates: string[];
  /** Catalog entries with no expected decision declared. */
  missingExpectations: string[];
  /** Seed expectation changed since the baseline was written. */
  changedExpectations: Array<{
    id: string;
    baselineExpected: DecisionType;
    currentExpected: DecisionType;
    observed: DecisionType;
  }>;
  /** Engine output changed while the seed expectation did not. */
  regressions: Array<{
    id: string;
    expected: DecisionType;
    baselineObserved: DecisionType;
    observed: DecisionType;
  }>;
  unchanged: number;
  /** 0 = no drift, 1 = drift/regression found. */
  exitStatus: 0 | 1;
}

function isDecision(value: unknown): value is DecisionType {
  return typeof value === "string" && (DECISION_TYPES as readonly string[]).includes(value);
}

function sortEntries(entries: ScenarioBaselineEntry[]): ScenarioBaselineEntry[] {
  return [...entries].sort((a, b) => a.id.localeCompare(b.id));
}

/** Build a baseline from catalog evaluations, sorted by id for stable diffs. */
export function buildScenarioBaseline(
  evaluations: ReadonlyArray<ScenarioEvaluation>,
): ScenarioBaseline {
  return {
    version: SCENARIO_BASELINE_VERSION,
    entries: sortEntries(
      evaluations.map((evaluation) => ({
        id: evaluation.scenario.id,
        expected: evaluation.expected,
        observed: evaluation.actual,
      })),
    ),
  };
}

/** Serialize a baseline deterministically (sorted entries, trailing newline). */
export function serializeScenarioBaseline(baseline: ScenarioBaseline): string {
  return (
    JSON.stringify(
      { version: baseline.version, entries: sortEntries(baseline.entries) },
      null,
      2,
    ) + "\n"
  );
}

/** Parse and validate baseline JSON; throws with a precise reason. */
export function parseScenarioBaseline(text: string): ScenarioBaseline {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Scenario baseline is not valid JSON.");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Scenario baseline must be a JSON object.");
  }
  const record = parsed as Record<string, unknown>;
  if (record.version !== SCENARIO_BASELINE_VERSION) {
    throw new Error(
      `Unsupported scenario baseline version ${JSON.stringify(record.version)}; ` +
        `expected ${SCENARIO_BASELINE_VERSION}.`,
    );
  }
  if (!Array.isArray(record.entries)) {
    throw new Error("Scenario baseline entries must be an array.");
  }
  const entries: ScenarioBaselineEntry[] = record.entries.map((entry, index) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`Scenario baseline entry ${index} must be an object.`);
    }
    const item = entry as Record<string, unknown>;
    if (typeof item.id !== "string" || item.id.trim() === "") {
      throw new Error(`Scenario baseline entry ${index} has no id.`);
    }
    if (!isDecision(item.expected) || !isDecision(item.observed)) {
      throw new Error(
        `Scenario baseline entry "${item.id}" must record expected and observed ` +
          `decisions (${DECISION_TYPES.join(", ")}).`,
      );
    }
    return { id: item.id, expected: item.expected, observed: item.observed };
  });
  return { version: SCENARIO_BASELINE_VERSION, entries: sortEntries(entries) };
}

function duplicateIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  return [...duplicates].sort();
}

/**
 * Compare the current catalog (seed inputs + fresh evaluations) with a
 * baseline. Pure and read-only: writing a new baseline is a separate,
 * explicit step in the developer command.
 */
export function compareScenarioBaseline(params: {
  baseline: ScenarioBaseline;
  scenarios: ReadonlyArray<SeedScenarioInput>;
  evaluations: ReadonlyArray<ScenarioEvaluation>;
}): ScenarioDriftReport {
  const { baseline, scenarios, evaluations } = params;
  const baselineById = new Map(baseline.entries.map((entry) => [entry.id, entry]));
  const catalogIds = scenarios.map((scenario) => scenario.id);
  const catalogIdSet = new Set(catalogIds);
  const evaluationById = new Map(
    evaluations.map((evaluation) => [evaluation.scenario.id, evaluation]),
  );

  const added = [...catalogIdSet].filter((id) => !baselineById.has(id)).sort();
  const missing = baseline.entries
    .map((entry) => entry.id)
    .filter((id) => !catalogIdSet.has(id))
    .sort();
  const duplicates = [
    ...new Set([
      ...duplicateIds(catalogIds),
      ...duplicateIds(baseline.entries.map((entry) => entry.id)),
    ]),
  ].sort();
  const missingExpectations = scenarios
    .filter((scenario) => !scenario.expectedDecision)
    .map((scenario) => scenario.id)
    .sort();

  const changedExpectations: ScenarioDriftReport["changedExpectations"] = [];
  const regressions: ScenarioDriftReport["regressions"] = [];
  let unchanged = 0;

  for (const scenario of scenarios) {
    const base = baselineById.get(scenario.id);
    const evaluation = evaluationById.get(scenario.id);
    if (!base || !scenario.expectedDecision || !evaluation) continue;
    if (scenario.expectedDecision !== base.expected) {
      changedExpectations.push({
        id: scenario.id,
        baselineExpected: base.expected,
        currentExpected: scenario.expectedDecision,
        observed: evaluation.actual,
      });
    } else if (evaluation.actual !== base.observed) {
      regressions.push({
        id: scenario.id,
        expected: scenario.expectedDecision,
        baselineObserved: base.observed,
        observed: evaluation.actual,
      });
    } else {
      unchanged += 1;
    }
  }
  changedExpectations.sort((a, b) => a.id.localeCompare(b.id));
  regressions.sort((a, b) => a.id.localeCompare(b.id));

  const drifted =
    added.length > 0 ||
    missing.length > 0 ||
    duplicates.length > 0 ||
    missingExpectations.length > 0 ||
    changedExpectations.length > 0 ||
    regressions.length > 0;

  return {
    version: SCENARIO_BASELINE_VERSION,
    added,
    missing,
    duplicates,
    missingExpectations,
    changedExpectations,
    regressions,
    unchanged,
    exitStatus: drifted ? 1 : 0,
  };
}

/** Deterministic human-readable rendering of a drift report. */
export function formatScenarioDriftReport(report: ScenarioDriftReport): string {
  const lines = [`Scenario expectation drift (baseline v${report.version})`];
  const section = (label: string, items: string[]) => {
    lines.push(`${label}: ${items.length}`);
    for (const item of items) lines.push(`  ${item}`);
  };
  section("added", report.added);
  section("missing", report.missing);
  section("duplicates", report.duplicates);
  section("missing expectations", report.missingExpectations);
  section(
    "changed expectations",
    report.changedExpectations.map(
      (item) =>
        `${item.id}: expected ${item.baselineExpected} -> ${item.currentExpected} ` +
        `(observed ${item.observed})`,
    ),
  );
  section(
    "evaluation regressions",
    report.regressions.map(
      (item) =>
        `${item.id}: observed ${item.baselineObserved} -> ${item.observed} ` +
        `(expected ${item.expected})`,
    ),
  );
  lines.push(`unchanged: ${report.unchanged}`);
  lines.push(report.exitStatus === 0 ? "No drift." : "Drift detected.");
  return lines.join("\n") + "\n";
}

export interface ScenarioDriftArgs {
  baselinePath?: string;
  format: "text" | "json";
  writeBaseline: boolean;
}

/** Parse developer-command flags; writing requires the explicit flag. */
export function parseScenarioDriftArgs(argv: string[]): ScenarioDriftArgs {
  const args: ScenarioDriftArgs = { format: "text", writeBaseline: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--write-baseline") {
      args.writeBaseline = true;
    } else if (arg === "--format") {
      const value = argv[++i];
      if (value !== "text" && value !== "json") {
        throw new Error("--format must be text or json.");
      }
      args.format = value;
    } else if (arg === "--baseline") {
      const value = argv[++i];
      if (!value) throw new Error("--baseline requires a path.");
      args.baselinePath = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}
