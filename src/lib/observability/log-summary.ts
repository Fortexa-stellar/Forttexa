/**
 * Offline summary of exported structured logs (#126).
 *
 * Input records are the JSON lines emitted by logger.ts. Only an allowlist
 * of derived fields ever reaches the output: a known event category, the
 * log level, a time-window start, a status class and counts. Raw lines,
 * messages, routes, request/user identifiers and every other field are
 * dropped, so a summary can be shared for incident review without leaking
 * the sensitive values redact.ts exists to keep out of logs.
 */

export const LOG_EVENT_CATEGORIES = [
  "agent-plan",
  "audit",
  "auth",
  "database",
  "decision",
  "health",
  "policy",
  "stellar",
  "submit",
  "other",
] as const;

export type LogEventCategory = (typeof LOG_EVENT_CATEGORIES)[number];
export type LogSummaryLevel = "info" | "warn" | "error";

export type MalformedReason =
  | "blank"
  | "invalid-json"
  | "not-an-object"
  | "invalid-timestamp"
  | "invalid-level"
  | "invalid-message"
  | "line-too-long";

export interface LogSummaryOptions {
  /** Stop after this many input lines (default 10_000). */
  maxRecords?: number;
  /** Lines longer than this are counted malformed, never parsed (default 8192). */
  maxLineLength?: number;
  /** Width of each time window in minutes (default 60). */
  windowMinutes?: number;
  /** Cap on distinct groups retained; the rest count as overflow (default 500). */
  maxGroups?: number;
}

export interface LogSummaryGroup {
  windowStart: string;
  category: LogEventCategory;
  level: LogSummaryLevel;
  count: number;
  /** Counts by HTTP status class, e.g. { "2xx": 3, "5xx": 1 }. */
  statusClasses: Record<string, number>;
}

export interface LogSummary {
  version: 1;
  windowMinutes: number;
  recordsRead: number;
  recordsSummarized: number;
  truncated: boolean;
  malformed: Record<MalformedReason, number>;
  overflowRecords: number;
  groups: LogSummaryGroup[];
}

const CATEGORY_PREFIXES: Array<[string, LogEventCategory]> = [
  ["agent plan", "agent-plan"],
  ["audit", "audit"],
  ["auth", "auth"],
  ["database", "database"],
  ["strict database", "database"],
  ["decision", "decision"],
  ["health", "health"],
  ["policy", "policy"],
  ["stellar", "stellar"],
  ["submit", "submit"],
  ["unexpected error in agent plan", "agent-plan"],
];

/** Map a log message to a known category; unknown messages are "other". */
export function categorizeLogMessage(message: string): LogEventCategory {
  const normalized = message.trim().toLowerCase();
  for (const [prefix, category] of CATEGORY_PREFIXES) {
    if (normalized.startsWith(prefix)) return category;
  }
  return "other";
}

function positiveInt(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved <= 0) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return resolved;
}

function statusClass(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isInteger(value)) return undefined;
  if (value < 100 || value > 599) return undefined;
  return `${Math.floor(value / 100)}xx`;
}

/**
 * Stream log lines (sync or async iterable) into a bounded summary.
 * Iteration stops once maxRecords lines have been read, so an unbounded
 * export cannot exhaust memory; `truncated` reports that this happened.
 */
export async function summarizeLogLines(
  lines: Iterable<string> | AsyncIterable<string>,
  options: LogSummaryOptions = {},
): Promise<LogSummary> {
  const maxRecords = positiveInt(options.maxRecords, 10_000, "maxRecords");
  const maxLineLength = positiveInt(options.maxLineLength, 8192, "maxLineLength");
  const windowMinutes = positiveInt(options.windowMinutes, 60, "windowMinutes");
  const maxGroups = positiveInt(options.maxGroups, 500, "maxGroups");
  const windowMs = windowMinutes * 60_000;

  const malformed: Record<MalformedReason, number> = {
    blank: 0,
    "invalid-json": 0,
    "not-an-object": 0,
    "invalid-timestamp": 0,
    "invalid-level": 0,
    "invalid-message": 0,
    "line-too-long": 0,
  };
  const groups = new Map<string, LogSummaryGroup>();
  let recordsRead = 0;
  let recordsSummarized = 0;
  let overflowRecords = 0;
  let truncated = false;

  for await (const line of lines) {
    if (recordsRead >= maxRecords) {
      truncated = true;
      break;
    }
    recordsRead += 1;

    if (line.length > maxLineLength) {
      malformed["line-too-long"] += 1;
      continue;
    }
    if (line.trim() === "") {
      malformed.blank += 1;
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      malformed["invalid-json"] += 1;
      continue;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      malformed["not-an-object"] += 1;
      continue;
    }
    const record = parsed as Record<string, unknown>;
    const ts = typeof record.ts === "string" ? Date.parse(record.ts) : Number.NaN;
    if (!Number.isFinite(ts)) {
      malformed["invalid-timestamp"] += 1;
      continue;
    }
    if (record.level !== "info" && record.level !== "warn" && record.level !== "error") {
      malformed["invalid-level"] += 1;
      continue;
    }
    if (typeof record.message !== "string" || record.message.trim() === "") {
      malformed["invalid-message"] += 1;
      continue;
    }

    const windowStart = new Date(Math.floor(ts / windowMs) * windowMs).toISOString();
    const category = categorizeLogMessage(record.message);
    const level = record.level;
    const key = `${windowStart}|${category}|${level}`;
    let group = groups.get(key);
    if (!group) {
      if (groups.size >= maxGroups) {
        overflowRecords += 1;
        continue;
      }
      group = { windowStart, category, level, count: 0, statusClasses: {} };
      groups.set(key, group);
    }
    group.count += 1;
    const cls = statusClass(record.statusCode);
    if (cls) group.statusClasses[cls] = (group.statusClasses[cls] ?? 0) + 1;
    recordsSummarized += 1;
  }

  const sorted = [...groups.values()].sort(
    (a, b) =>
      a.windowStart.localeCompare(b.windowStart) ||
      a.category.localeCompare(b.category) ||
      a.level.localeCompare(b.level),
  );
  for (const group of sorted) {
    group.statusClasses = Object.fromEntries(
      Object.entries(group.statusClasses).sort(([a], [b]) => a.localeCompare(b)),
    );
  }

  return {
    version: 1,
    windowMinutes,
    recordsRead,
    recordsSummarized,
    truncated,
    malformed,
    overflowRecords,
    groups: sorted,
  };
}

/** Deterministic human-readable rendering of a summary. */
export function formatLogSummary(summary: LogSummary): string {
  const malformedTotal = Object.values(summary.malformed).reduce((a, b) => a + b, 0);
  const lines = [
    `Log summary (${summary.windowMinutes}m windows)`,
    `records: ${summary.recordsRead} read, ${summary.recordsSummarized} summarized, ` +
      `${malformedTotal} malformed, ${summary.overflowRecords} overflow` +
      (summary.truncated ? ", truncated at record limit" : ""),
  ];
  for (const [reason, count] of Object.entries(summary.malformed)) {
    if (count > 0) lines.push(`malformed ${reason}: ${count}`);
  }
  for (const group of summary.groups) {
    const statuses = Object.entries(group.statusClasses)
      .map(([cls, count]) => `${cls}=${count}`)
      .join(" ");
    lines.push(
      `${group.windowStart} ${group.category} ${group.level} count=${group.count}` +
        (statuses ? ` ${statuses}` : ""),
    );
  }
  return lines.join("\n") + "\n";
}
