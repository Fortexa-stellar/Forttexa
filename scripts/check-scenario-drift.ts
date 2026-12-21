import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildScenarioBaseline,
  compareScenarioBaseline,
  formatScenarioDriftReport,
  parseScenarioBaseline,
  parseScenarioDriftArgs,
  serializeScenarioBaseline,
} from "../src/lib/scenarios/baseline";
import { evaluateScenarioCatalog } from "../src/lib/scenarios/evaluate";
import { demoScenarios } from "../src/lib/scenarios/seed";

/**
 * Scenario expectation drift check (#130).
 *
 * Usage: npm run scenarios:drift -- [--baseline path] [--format text|json]
 *        [--write-baseline]
 *
 * Read-only by default: compares the seeded catalog and fresh evaluator
 * output against the committed baseline. A new baseline is written only
 * with the explicit --write-baseline flag.
 * Exit codes: 0 = no drift (or baseline written), 1 = drift, 2 = usage/IO error.
 */
const defaultBaselinePath = resolve(
  fileURLToPath(new URL("../src/lib/scenarios/scenario-baseline.json", import.meta.url)),
);

(async () => {
  try {
    const args = parseScenarioDriftArgs(process.argv.slice(2));
    const baselinePath = args.baselinePath
      ? resolve(process.cwd(), args.baselinePath)
      : defaultBaselinePath;
    const evaluations = await evaluateScenarioCatalog();

    if (args.writeBaseline) {
      writeFileSync(baselinePath, serializeScenarioBaseline(buildScenarioBaseline(evaluations)));
      console.log(`Wrote scenario baseline (${evaluations.length} entries) to ${baselinePath}`);
      return;
    }

    const baseline = parseScenarioBaseline(readFileSync(baselinePath, "utf8"));
    const report = compareScenarioBaseline({
      baseline,
      scenarios: demoScenarios,
      evaluations,
    });
    process.stdout.write(
      args.format === "json"
        ? JSON.stringify(report, null, 2) + "\n"
        : formatScenarioDriftReport(report),
    );
    process.exitCode = report.exitStatus;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
})();
