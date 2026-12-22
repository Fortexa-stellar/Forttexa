/**
 * Read-only migration diagnostics for the operations dashboard.
 *
 * Compares the revisions recorded in the database with the migration registry
 * this build ships. It never runs a migration and never reports SQL text,
 * file paths or connection details. Every list is bounded so a corrupted
 * migration table cannot grow the response without limit.
 */

export const MAX_MIGRATION_REPORT_ITEMS = 50;

export type MigrationRevisionRead =
  | {
      configured: boolean;
      ok: true;
      /** Raw recorded revision values, in the order the database returned them. */
      revisions: unknown[];
    }
  | {
      configured: boolean;
      ok: false;
    };

export type MigrationReportSummary = {
  applied: number;
  pending: number;
  unexpected: number;
  unreadable: number;
};

export type MigrationReport = {
  registryCount: number;
  ready: boolean;
  readFailed: boolean;
  truncated: boolean;
  summary: MigrationReportSummary;
  /** Bounded, ordered revision lists. Only revision ids are included. */
  applied: string[];
  pending: string[];
  unexpected: string[];
  unreadable: string[];
  /** Ordered human-readable diagnostics for the dashboard. */
  diagnostics: string[];
};

function bounded(values: string[], limit: number): { values: string[]; truncated: boolean } {
  const max = Math.max(0, limit);
  return {
    values: values.slice(0, max),
    truncated: values.length > max,
  };
}

/**
 * Classify recorded revisions against a registry without upgrading anything.
 *
 * - applied: registry revisions recorded by the database (registry order)
 * - pending: registry revisions not recorded yet (registry order)
 * - unexpected: recorded revisions that are not in this build's registry
 * - unreadable: recorded entries that are not usable revision ids; only the
 *   row position is reported, never the raw value
 */
export function buildMigrationReport(
  registryIds: readonly string[],
  recorded: MigrationRevisionRead,
  limit: number = MAX_MIGRATION_REPORT_ITEMS,
): MigrationReport {
  const registry = Array.from(new Set(registryIds));
  const registrySet = new Set(registry);

  if (!recorded.ok) {
    const diagnostics = [
      "Recorded revisions could not be read from the database. No upgrade was attempted.",
    ];
    return {
      registryCount: registry.length,
      ready: false,
      readFailed: true,
      truncated: registry.length > limit,
      summary: {
        applied: 0,
        pending: registry.length,
        unexpected: 0,
        unreadable: 0,
      },
      applied: [],
      pending: bounded(registry, limit).values,
      unexpected: [],
      unreadable: [],
      diagnostics,
    };
  }

  const recordedIds: string[] = [];
  const unreadable: string[] = [];

  recorded.revisions.forEach((revision, index) => {
    if (typeof revision === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(revision)) {
      recordedIds.push(revision.trim());
    } else {
      unreadable.push(`row ${index + 1} (unreadable revision value)`);
    }
  });

  const recordedSet = new Set(recordedIds);
  const appliedAll = registry.filter((id) => recordedSet.has(id));
  const pendingAll = registry.filter((id) => !recordedSet.has(id));
  const unexpectedAll = recordedIds.filter((id) => !registrySet.has(id));

  const applied = bounded(appliedAll, limit);
  const pendingBounded = bounded(pendingAll, limit);
  const unexpectedBounded = bounded(unexpectedAll, limit);
  const unreadableBounded = bounded(unreadable, limit);
  const truncated =
    applied.truncated ||
    pendingBounded.truncated ||
    unexpectedBounded.truncated ||
    unreadableBounded.truncated;

  const ready =
    recorded.configured &&
    pendingAll.length === 0 &&
    unexpectedAll.length === 0 &&
    unreadable.length === 0;

  const diagnostics: string[] = [];
  if (!recorded.configured) {
    diagnostics.push("Database is not configured; no recorded database revisions are available.");
  }
  if (unexpectedAll.length > 0) {
    diagnostics.push(
      `Unexpected revisions not in this build's registry: ${unexpectedBounded.values.slice(0, 5).join(", ")}${unexpectedAll.length > 5 ? ", …" : ""}`,
    );
  }
  if (unreadable.length > 0) {
    diagnostics.push(
      `Unreadable revision entries: ${unreadableBounded.values.slice(0, 5).join(", ")}${unreadable.length > 5 ? ", …" : ""}`,
    );
  }
  if (pendingAll.length > 0) {
    diagnostics.push(
      `Pending revisions (not applied, no upgrade performed): ${pendingBounded.values.slice(0, 5).join(", ")}${pendingAll.length > 5 ? ", …" : ""}`,
    );
  }
  if (diagnostics.length === 0) {
    diagnostics.push(`All ${appliedAll.length} recorded revision(s) match the registry.`);
  }

  return {
    registryCount: registry.length,
    ready,
    readFailed: false,
    truncated,
    summary: {
      applied: appliedAll.length,
      pending: pendingAll.length,
      unexpected: unexpectedAll.length,
      unreadable: unreadable.length,
    },
    applied: applied.values,
    pending: pendingBounded.values,
    unexpected: unexpectedBounded.values,
    unreadable: unreadableBounded.values,
    diagnostics,
  };
}
