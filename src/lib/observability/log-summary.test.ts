import { describe, expect, it } from "vitest";

import {
  categorizeLogMessage,
  formatLogSummary,
  summarizeLogLines,
} from "@/lib/observability/log-summary";

const line = (record: Record<string, unknown>) => JSON.stringify(record);

describe("offline log summary", () => {
  it("groups by category, level and time window with status classes", async () => {
    const summary = await summarizeLogLines(
      [
        line({ ts: "2026-12-21T10:05:00.000Z", level: "warn", message: "Auth login rate limited", statusCode: 429 }),
        line({ ts: "2026-12-21T10:55:00.000Z", level: "warn", message: "Auth login blocked by lockout", statusCode: 403 }),
        line({ ts: "2026-12-21T11:01:00.000Z", level: "error", message: "Decision route internal error", statusCode: 500 }),
      ],
      { windowMinutes: 60 },
    );
    expect(summary.recordsSummarized).toBe(3);
    expect(summary.groups).toEqual([
      {
        windowStart: "2026-12-21T10:00:00.000Z",
        category: "auth",
        level: "warn",
        count: 2,
        statusClasses: { "4xx": 2 },
      },
      {
        windowStart: "2026-12-21T11:00:00.000Z",
        category: "decision",
        level: "error",
        count: 1,
        statusClasses: { "5xx": 1 },
      },
    ]);
  });

  it("handles mixed timestamp formats and out-of-order records deterministically", async () => {
    const summary = await summarizeLogLines([
      line({ ts: "2026-12-21T12:30:00+02:00", level: "info", message: "Policy read success" }),
      line({ ts: "2026-12-21T09:15:00.000Z", level: "info", message: "Health check requested" }),
    ]);
    expect(summary.groups.map((g) => g.windowStart)).toEqual([
      "2026-12-21T09:00:00.000Z",
      "2026-12-21T10:00:00.000Z",
    ]);
  });

  it("counts malformed rows by reason without failing", async () => {
    const summary = await summarizeLogLines(
      [
        "",
        "not json",
        "[1,2]",
        line({ ts: "nope", level: "info", message: "Auth login success" }),
        line({ ts: "2026-12-21T10:00:00Z", level: "debug", message: "Auth login success" }),
        line({ ts: "2026-12-21T10:00:00Z", level: "info" }),
        "x".repeat(100),
        line({ ts: "2026-12-21T10:00:00Z", level: "info", message: "Auth login success" }),
      ],
      { maxLineLength: 90 },
    );
    expect(summary.malformed).toEqual({
      blank: 1,
      "invalid-json": 1,
      "not-an-object": 1,
      "invalid-timestamp": 1,
      "invalid-level": 1,
      "invalid-message": 1,
      "line-too-long": 1,
    });
    expect(summary.recordsSummarized).toBe(1);
  });

  it("never emits raw lines, identifiers or sensitive fields", async () => {
    const wallet = "G" + "A".repeat(55);
    const summary = await summarizeLogLines([
      line({
        ts: "2026-12-21T10:00:00Z",
        level: "warn",
        message: `Auth login rejected for ${wallet} token=supersecret`,
        requestId: "req-123",
        userId: wallet,
        route: "/api/auth/login",
        authorization: "Bearer supersecret",
      }),
    ]);
    const rendered = JSON.stringify(summary) + formatLogSummary(summary);
    expect(rendered).not.toContain(wallet);
    expect(rendered).not.toContain("supersecret");
    expect(rendered).not.toContain("req-123");
    expect(rendered).not.toContain("/api/auth/login");
    expect(summary.groups[0]).toMatchObject({ category: "auth", count: 1 });
  });

  it("bounds records and groups under high cardinality", async () => {
    async function* many() {
      for (let i = 0; i < 100; i += 1) {
        yield line({
          ts: new Date(Date.UTC(2026, 11, 21, 0, i)).toISOString(),
          level: "info",
          message: `Unknown event ${i}`,
          requestId: `req-${i}`,
        });
      }
    }
    const summary = await summarizeLogLines(many(), {
      maxRecords: 10,
      maxGroups: 3,
      windowMinutes: 1,
    });
    expect(summary.recordsRead).toBe(10);
    expect(summary.truncated).toBe(true);
    expect(summary.groups).toHaveLength(3);
    expect(summary.overflowRecords).toBe(7);
    expect(summary.groups.every((g) => g.category === "other")).toBe(true);
  });

  it("categorizes known messages and defaults to other", () => {
    expect(categorizeLogMessage("Submit signed route rate limited")).toBe("submit");
    expect(categorizeLogMessage("Database operation failed")).toBe("database");
    expect(categorizeLogMessage("Something novel")).toBe("other");
  });
});
