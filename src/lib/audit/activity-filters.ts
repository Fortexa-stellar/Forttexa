import { AUDIT_PAGE_DEFAULT_LIMIT } from "@/lib/audit/pagination";

export const AUDIT_DECISION_OPTIONS = [
  "APPROVE",
  "WARN",
  "REQUIRE_APPROVAL",
  "BLOCK",
] as const;

export type AuditFilterParams = {
  from?: string;
  to?: string;
  decision?: string;
};

export type ActivityFilterInput = {
  fromDate: string;
  toDate: string;
  decision: string;
};

export const ACTIVITY_PAGE_LIMIT = AUDIT_PAGE_DEFAULT_LIMIT;

function isDateOnly(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/**
 * Reads the shared filter parameters from a query string. `from` and `to` are
 * ISO 8601 UTC bounds, and `decision` is one of the audit decision values.
 */
export function auditFilterFromSearchParams(params: URLSearchParams): AuditFilterParams {
  return {
    from: params.get("from") ?? undefined,
    to: params.get("to") ?? undefined,
    decision: params.get("decision") ?? undefined,
  };
}

/**
 * Turns the date inputs (YYYY-MM-DD) into inclusive UTC bounds. A full ISO
 * string is passed through unchanged so the API validator can accept or reject
 * it with its normal error message.
 */
export function auditFilterFromInputs(input: ActivityFilterInput): AuditFilterParams {
  const fromDate = input.fromDate.trim();
  const toDate = input.toDate.trim();
  const decision = input.decision.trim();

  return {
    from: fromDate ? (isDateOnly(fromDate) ? `${fromDate}T00:00:00.000Z` : fromDate) : undefined,
    to: toDate ? (isDateOnly(toDate) ? `${toDate}T23:59:59.999Z` : toDate) : undefined,
    decision: decision || undefined,
  };
}

/**
 * Serializes only the active filter bounds. The timeline route and the
 * scope=mine export use this same builder so they always agree.
 */
export function buildAuditFilterSearchParams(filter: AuditFilterParams): URLSearchParams {
  const params = new URLSearchParams();
  if (filter.from !== undefined) params.set("from", filter.from);
  if (filter.to !== undefined) params.set("to", filter.to);
  if (filter.decision !== undefined) params.set("decision", filter.decision);
  return params;
}

export function buildAuditTimelineUrl(
  filter: AuditFilterParams,
  options: { cursor?: string | null; limit?: number } = {},
): string {
  const params = buildAuditFilterSearchParams(filter);
  params.set("limit", String(options.limit ?? ACTIVITY_PAGE_LIMIT));
  if (options.cursor) params.set("cursor", options.cursor);
  return `/api/audit?${params.toString()}`;
}

export function buildAuditExportUrl(filter: AuditFilterParams, format: "csv" | "json" = "csv"): string {
  const params = new URLSearchParams({ format, scope: "mine" });
  for (const [key, value] of buildAuditFilterSearchParams(filter)) {
    params.set(key, value);
  }
  return `/api/audit/export?${params.toString()}`;
}
