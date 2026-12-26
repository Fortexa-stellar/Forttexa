import { describe, expect, it } from "vitest";

import {
  MAX_MIGRATION_REPORT_ITEMS,
  buildMigrationReport,
  type MigrationRevisionRead,
} from "@/lib/readiness/migration-report";

const REGISTRY = ["001_initial", "002_audit", "003_idempotency"];

describe("migration report", () => {
  it("classifies applied, pending, unexpected and unreadable revisions", () => {
    const recorded: MigrationRevisionRead = {
      configured: true,
      ok: true,
      revisions: ["001_initial", "002_audit", "999_unknown", null, "", 42],
    };
    const report = buildMigrationReport(REGISTRY, recorded);

    expect(report.summary).toEqual({ applied: 2, pending: 1, unexpected: 1, unreadable: 3 });
    expect(report.applied).toEqual(["001_initial", "002_audit"]);
    expect(report.pending).toEqual(["003_idempotency"]);
    expect(report.unexpected).toEqual(["999_unknown"]);
    expect(report.unreadable).toEqual([
      "row 4 (unreadable revision value)",
      "row 5 (unreadable revision value)",
      "row 6 (unreadable revision value)",
    ]);
    expect(report.ready).toBe(false);
    // Only ids and row positions are reported: no SQL, paths or connections.
    const json = JSON.stringify(report);
    expect(json).not.toMatch(/CREATE TABLE|ALTER TABLE|SELECT|postgres(ql)?:\/\//i);
  });

  it("reports missing revisions as pending without upgrading", () => {
    const report = buildMigrationReport(REGISTRY, { configured: true, ok: true, revisions: ["001_initial"] });
    expect(report.summary.pending).toBe(2);
    expect(report.pending).toEqual(["002_audit", "003_idempotency"]);
    expect(report.diagnostics.join(" ")).toContain("no upgrade performed");
    expect(report.ready).toBe(false);
  });

  it("is ready when all recorded revisions match the registry", () => {
    const report = buildMigrationReport(REGISTRY, { configured: true, ok: true, revisions: [...REGISTRY] });
    expect(report.ready).toBe(true);
    expect(report.summary).toEqual({ applied: 3, pending: 0, unexpected: 0, unreadable: 0 });
    expect(report.diagnostics[0]).toContain("match the registry");
  });

  it("handles read failures without leaking connection details", () => {
    const report = buildMigrationReport(REGISTRY, { configured: true, ok: false });
    expect(report.readFailed).toBe(true);
    expect(report.ready).toBe(false);
    expect(report.summary).toEqual({ applied: 0, pending: 3, unexpected: 0, unreadable: 0 });
    expect(report.diagnostics[0]).toContain("could not be read");
    expect(report.diagnostics[0]).toContain("No upgrade was attempted");
  });

  it("treats a database-free deployment as not configured and not ready", () => {
    const report = buildMigrationReport(REGISTRY, { configured: false, ok: true, revisions: [] });
    expect(report.ready).toBe(false);
    expect(report.diagnostics.join(" ")).toContain("Database is not configured");
  });

  it("bounds long revision lists and marks truncation", () => {
    const many = Array.from({ length: MAX_MIGRATION_REPORT_ITEMS + 10 }, (_, index) => `extra_${index}`);
    const registry = Array.from({ length: MAX_MIGRATION_REPORT_ITEMS + 10 }, (_, index) => `reg_${index}`);
    const report = buildMigrationReport(registry, { configured: true, ok: true, revisions: many });
    expect(report.pending).toHaveLength(MAX_MIGRATION_REPORT_ITEMS);
    expect(report.unexpected).toHaveLength(MAX_MIGRATION_REPORT_ITEMS);
    expect(report.truncated).toBe(true);
    expect(report.summary.pending).toBe(MAX_MIGRATION_REPORT_ITEMS + 10);
  });
});
