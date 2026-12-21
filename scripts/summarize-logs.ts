import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

import {
  formatLogSummary,
  summarizeLogLines,
  type LogSummaryOptions,
} from "../src/lib/observability/log-summary";

/**
 * Offline log summary for incident review (#126).
 *
 * Usage: npm run ops:log-summary -- [file] [--format json|text]
 *        [--window-minutes N] [--max-records N] [--max-groups N]
 * Reads stdin when no file is given. Output contains only allowlisted
 * aggregates (category, level, window, status class, counts).
 */
function parseArgs(argv: string[]): { file?: string; format: "text" | "json"; options: LogSummaryOptions } {
  const options: LogSummaryOptions = {};
  let format: "text" | "json" = "text";
  let file: string | undefined;
  const numberFlag = (name: string, value: string | undefined): number => {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new Error(`${name} requires a positive integer.`);
    }
    return parsed;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--format") {
      const value = argv[++i];
      if (value !== "text" && value !== "json") throw new Error("--format must be text or json.");
      format = value;
    } else if (arg === "--window-minutes") {
      options.windowMinutes = numberFlag(arg, argv[++i]);
    } else if (arg === "--max-records") {
      options.maxRecords = numberFlag(arg, argv[++i]);
    } else if (arg === "--max-groups") {
      options.maxGroups = numberFlag(arg, argv[++i]);
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown argument: ${arg}`);
    } else if (file === undefined) {
      file = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  return { file, format, options };
}

(async () => {
  try {
    const { file, format, options } = parseArgs(process.argv.slice(2));
    const input = file ? createReadStream(file, "utf8") : process.stdin;
    const lines = createInterface({ input, crlfDelay: Infinity });
    const summary = await summarizeLogLines(lines, options);
    process.stdout.write(
      format === "json" ? JSON.stringify(summary, null, 2) + "\n" : formatLogSummary(summary),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
})();
