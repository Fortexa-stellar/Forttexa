import { NextRequest, NextResponse } from "next/server";

import { markNoStore } from "@/lib/audit/no-store";
import { requireAuth } from "@/lib/auth/require-auth";
import { buildAuditExportFilename } from "@/lib/audit/export-filename";
import { logError } from "@/lib/observability/logger";
import {
  AUDIT_EXPORT_MAX_ROWS,
  AUDIT_EXPORT_PAGE_SIZE,
  getAuditExportSnapshot,
  listAuditExportPage,
  validateAuditFilter,
} from "@/lib/storage/audit-store";
import type { AuditFilter } from "@/lib/storage/audit-store";
import { escapeCsvCell } from "@/utils/csv.utils";

const CSV_COLUMNS = ["timestamp", "decision", "domain", "actionName", "amountXLM"] as const;
const encoder = new TextEncoder();

function csvRow(values: readonly unknown[]) {
  return `${values.map(escapeCsvCell).join(",")}\r\n`;
}

function csvEntry(entry: {
  timestamp: string;
  decision: string;
  action: { domain: string; name: string; amountXLM: number };
}) {
  return csvRow([
    entry.timestamp,
    entry.decision,
    entry.action.domain,
    entry.action.name,
    entry.action.amountXLM,
  ]);
}

function jsonError(status: number, error: string) {
  return NextResponse.json(
    { error },
    {
      status,
      headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    },
  );
}

export async function GET(request: NextRequest) {
  const auth = requireAuth(request);
  if (!auth.ok) return markNoStore(auth.response);

  const params = request.nextUrl.searchParams;
  const from = params.get("from") ?? undefined;
  const to = params.get("to") ?? undefined;
  const decision = params.get("decision") ?? undefined;
  const filter: AuditFilter = { from, to, decision };
  const validationError = validateAuditFilter(filter);
  if (validationError) return jsonError(400, validationError);
  if (from && to && Date.parse(from) > Date.parse(to)) {
    return jsonError(400, "'from' must be earlier than or equal to 'to'.");
  }

  try {
    const snapshot = await getAuditExportSnapshot(auth.session.userId, filter);
    const rowLimit = Math.min(snapshot.totalRows, AUDIT_EXPORT_MAX_ROWS);
    let rowsSent = 0;
    let afterSequence = 0;
    let headerSent = false;
    let cancelled = false;

    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (cancelled || request.signal.aborted) return;
        try {
          if (!headerSent) {
            controller.enqueue(encoder.encode(csvRow(CSV_COLUMNS)));
            headerSent = true;
          }

          if (rowsSent >= rowLimit) {
            controller.close();
            return;
          }

          const page = await listAuditExportPage(
            auth.session.userId,
            filter,
            afterSequence,
            snapshot.upperBound,
            Math.min(AUDIT_EXPORT_PAGE_SIZE, rowLimit - rowsSent),
          );
          if (cancelled || request.signal.aborted) return;
          if (page.length === 0) {
            controller.close();
            return;
          }

          const chunk = page.map(({ entry }) => csvEntry(entry)).join("");
          afterSequence = page.at(-1)!.sequence;
          rowsSent += page.length;
          controller.enqueue(encoder.encode(chunk));

          if (rowsSent >= rowLimit) controller.close();
        } catch (error) {
          logError("Activity period export stream failed", {
            userId: auth.session.userId,
            detail: error instanceof Error ? error.message : "unknown",
          });
          controller.error(error);
        }
      },
      cancel() {
        cancelled = true;
      },
    });

    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename=${buildAuditExportFilename("mine")}`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Audit-Export-Count": String(rowLimit),
        "X-Audit-Export-Truncated": String(snapshot.totalRows > AUDIT_EXPORT_MAX_ROWS),
      },
    });
  } catch (error) {
    logError("Activity period export failed", {
      userId: auth.session.userId,
      detail: error instanceof Error ? error.message : "unknown",
    });
    return jsonError(500, "Could not export the selected activity period.");
  }
}
