import { NextRequest } from "next/server";

import { requireActiveAuth } from "@/lib/auth/require-auth";
import { jsonWithRequestContext } from "@/lib/observability/http";
import { getRequestLogContext, logWarn } from "@/lib/observability/logger";
import { buildMigrationReport } from "@/lib/readiness/migration-report";
import { readRecordedMigrationRevisions } from "@/lib/storage/db";
import { STORAGE_MIGRATIONS } from "@/lib/storage/migrations";

/**
 * Admin-only (operator role) migration diagnostics. Compares recorded
 * revisions with the registry without running an upgrade. The body contains
 * only revision ids and counters — never SQL, paths or connection details.
 */
export async function GET(request: NextRequest) {
  const startedAtMs = Date.now();
  const context = getRequestLogContext(request, "/api/ops/migrations");
  const auth = await requireActiveAuth(request, { allowedRoles: ["operator"] });

  if (!auth.ok) {
    logWarn("Migration diagnostics unauthorized", context);
    return auth.response;
  }

  const recorded = await readRecordedMigrationRevisions();
  const registryIds = STORAGE_MIGRATIONS.map((migration) => migration.id);
  const report = buildMigrationReport(registryIds, recorded);

  return jsonWithRequestContext(request, {
    route: "/api/ops/migrations",
    startedAtMs,
    status: 200,
    noStore: true,
    headers: { "Cache-Control": "no-store" },
    body: { ok: true, report },
  });
}
