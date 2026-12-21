'use client';

import { useEffect, useState } from "react";
import { Clock4, ScrollText } from "lucide-react";

import { DecisionBadge } from "@/components/decision-badge";
import { Card, CardContent } from "@/components/ui/card";
import type {
  AuditDecisionComparison,
  AuditDecisionProjection,
} from "@/lib/audit/compare";
import { formatAuditTimestamp } from "@/lib/utils/format";
import type { AuditEntry } from "@/lib/types/domain";

function ComparisonSide({
  label,
  side,
  testId,
}: {
  label: string;
  side: AuditDecisionProjection;
  testId: string;
}) {
  return (
    <div className="rounded-lg border border-[hsl(var(--border))] p-3 text-sm" data-testid={testId}>
      <p className="text-xs uppercase tracking-wider text-[hsl(var(--muted-foreground))]">{label}</p>
      {!side.available ? (
        <p className="mt-1 text-[hsl(var(--muted-foreground))]">
          Record not found or not accessible. No data is shown for this entry.
        </p>
      ) : (
        <div className="mt-2 space-y-1">
          <p className="font-mono text-xs break-all">{side.id}</p>
          <p className="font-medium">{side.action?.name ?? "Unknown action"}</p>
          <p>Outcome: {side.decision ?? "Unknown"}</p>
          <p>Analyzer: {side.analyzer.availability}</p>
          <p>Reason code: {side.reasonCode ?? "none"}</p>
          <p className="break-words">
            Triggers: {side.triggeredPolicies.length > 0 ? side.triggeredPolicies.join(", ") : "none"}
          </p>
        </div>
      )}
    </div>
  );
}

function ComparisonPanel({ comparison }: { comparison: AuditDecisionComparison }) {
  return (
    <div className="mt-3 space-y-3" data-testid="audit-comparison">
      <div className="grid gap-3 sm:grid-cols-2">
        <ComparisonSide label="First decision" side={comparison.first} testId="comparison-first" />
        <ComparisonSide label="Second decision" side={comparison.second} testId="comparison-second" />
      </div>
      <div className="rounded-lg bg-[hsl(var(--muted)/0.35)] p-3 text-sm" data-testid="comparison-summary">
        <p>
          Outcome:{" "}
          <span className="font-semibold">
            {comparison.first.available && comparison.second.available
              ? comparison.sameDecision
                ? "Same outcome"
                : "Different outcomes"
              : "Comparison incomplete"}
          </span>
        </p>
        <p>
          Trigger set:{" "}
          <span className="font-semibold">
            {comparison.triggers.sameSet
              ? comparison.triggers.reordered
                ? "Same codes in a different order"
                : "Same trigger codes"
              : "Different trigger codes"}
          </span>
        </p>
        {comparison.triggers.firstOnly.length > 0 || comparison.triggers.secondOnly.length > 0 ? (
          <p>
            First only: {comparison.triggers.firstOnly.join(", ") || "none"} · Second only:{" "}
            {comparison.triggers.secondOnly.join(", ") || "none"}
          </p>
        ) : null}
        <p>
          Analyzer availability: {comparison.analyzer.first} vs {comparison.analyzer.second}
        </p>
        <p>
          Reason codes: {comparison.reasonCodes.first ?? "none"} vs{" "}
          {comparison.reasonCodes.second ?? "none"}
        </p>
        <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
          Payment payloads are excluded from this comparison.
        </p>
      </div>
    </div>
  );
}

export function ActivityTimeline({
  entries = [],
  compact = false,
}: {
  entries?: AuditEntry[];
  compact?: boolean;
}) {
  const [firstSelectionId, setFirstSelectionId] = useState<string | null>(null);
  const [secondSelectionId, setSecondSelectionId] = useState<string | null>(null);
  const [comparison, setComparison] = useState<AuditDecisionComparison | null>(null);
  const [comparisonError, setComparisonError] = useState<string | null>(null);
  const [comparisonLoading, setComparisonLoading] = useState(false);

  useEffect(() => {
    if (!firstSelectionId || !secondSelectionId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale comparison when a selection is removed
      setComparison(null);
      setComparisonError(null);
      setComparisonLoading(false);
      return;
    }

    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading indicator for the selected pair
    setComparisonLoading(true);
    setComparisonError(null);
    void fetch(
      `/api/audit/compare?first=${encodeURIComponent(firstSelectionId)}&second=${encodeURIComponent(secondSelectionId)}`,
      { cache: "no-store" },
    )
      .then(async (response) => {
        const payload = (await response.json().catch(() => ({}))) as
          | AuditDecisionComparison
          | { error?: string };
        if (!response.ok) {
          throw new Error(
            "error" in payload && payload.error ? payload.error : "Failed to compare audit entries.",
          );
        }
        return payload as AuditDecisionComparison;
      })
      .then((payload) => {
        if (!cancelled) {
          setComparison(payload);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setComparison(null);
          setComparisonError(
            error instanceof Error ? error.message : "Failed to compare audit entries.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setComparisonLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [firstSelectionId, secondSelectionId]);

  if (!entries || entries.length === 0) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-sm text-[hsl(var(--muted-foreground))]">
          No audit entries yet. Run an evaluation in the Console to populate this timeline.
        </CardContent>
      </Card>
    );
  }

  const visible = compact ? entries.slice(0, 5) : entries;

  const firstIsOnCurrentPage =
    firstSelectionId !== null && entries.some((entry) => entry.id === firstSelectionId);

  return (
    <div className="relative space-y-3">
      {!compact ? (
        <div className="surface rounded-xl p-4" data-testid="audit-comparison-selector">
          <p className="text-sm font-semibold">Compare two decisions</p>
          <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
            Choose two entries from your own audit history. The first selection is kept when the
            visible page changes.
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs text-[hsl(var(--muted-foreground))]">
              First entry
              <select
                value={firstSelectionId ?? ""}
                data-testid="comparison-first-select"
                onChange={(event) => setFirstSelectionId(event.target.value || null)}
                className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.35)] px-2 py-1 text-sm"
              >
                <option value="">Select first entry</option>
                {entries.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.id} — {entry.action.name} ({entry.decision})
                  </option>
                ))}
                {firstSelectionId && !firstIsOnCurrentPage ? (
                  <option value={firstSelectionId}>{firstSelectionId} (kept selection)</option>
                ) : null}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-[hsl(var(--muted-foreground))]">
              Second entry
              <select
                value={secondSelectionId ?? ""}
                data-testid="comparison-second-select"
                onChange={(event) => setSecondSelectionId(event.target.value || null)}
                className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.35)] px-2 py-1 text-sm"
              >
                <option value="">Select second entry</option>
                {entries.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.id} — {entry.action.name} ({entry.decision})
                  </option>
                ))}
              </select>
            </label>
          </div>
          {firstSelectionId && !secondSelectionId ? (
            <p className="mt-2 text-xs text-[hsl(var(--muted-foreground))]">
              Select a second entry to compare.
            </p>
          ) : null}
          {comparisonLoading ? (
            <p className="mt-2 text-xs text-[hsl(var(--muted-foreground))]">Loading comparison...</p>
          ) : null}
          {comparisonError ? (
            <p role="alert" className="mt-2 text-sm text-red-400" data-testid="comparison-error">
              {comparisonError}
            </p>
          ) : null}
          {comparison ? <ComparisonPanel comparison={comparison} /> : null}
        </div>
      ) : null}
      {!compact ? (
        <div className="absolute bottom-0 left-[7px] top-0 hidden w-px bg-[hsl(var(--border))] md:block" />
      ) : null}
      {visible.map((entry) => {
        const timeInfo = formatAuditTimestamp(entry.timestamp);

        return (
          <div
            key={entry.id}
            className={`relative surface rounded-xl p-4 transition hover:border-[hsl(var(--accent)/0.15)] ${compact ? "" : "md:ml-5"}`}
          >
            {!compact ? (
              <div className="absolute -left-[3px] top-6 hidden h-2 w-2 rounded-full border border-[hsl(var(--accent)/0.5)] bg-[hsl(var(--accent)/0.3)] md:block" />
            ) : null}
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
              <div className="min-w-0 flex-1">
                <p className="font-medium break-words">{entry.action.name}</p>
                <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
                  {timeInfo.isValid && timeInfo.dateTime ? (
                    <time dateTime={timeInfo.dateTime}>{timeInfo.formatted}</time>
                  ) : (
                    <time>{timeInfo.formatted}</time>
                  )}
                  {" "}· {entry.action.amountXLM} XLM
                </p>
              </div>
              <div className="flex shrink-0 sm:block">
                <DecisionBadge decision={entry.decision} />
              </div>
            </div>
            {!compact ? (
              <div className="mt-3 space-y-2 text-sm text-[hsl(var(--muted-foreground))]">
                <p className="rounded-lg bg-[hsl(var(--muted)/0.35)] px-3 py-2 break-words">{entry.explanation}</p>
                <p className="inline-flex items-center gap-1 text-xs break-all">
                  <ScrollText aria-hidden="true" className="h-3 w-3 shrink-0" /> {entry.id}
                </p>
              </div>
            ) : (
              <p className="mt-2 truncate text-xs text-[hsl(var(--muted-foreground))]">{entry.explanation}</p>
            )}
            {!compact ? (
              <div className="mt-2 grid gap-2 sm:grid-cols-3">
                <div className="rounded-lg bg-[hsl(var(--muted)/0.35)] px-3 py-2 text-xs">
                  <p className="mb-0.5 uppercase tracking-wider text-[hsl(var(--accent))]">Tool</p>
                  <p className="truncate" title={entry.action.name}>
                    {entry.action.name}
                  </p>
                </div>
                <div className="rounded-lg bg-[hsl(var(--muted)/0.35)] px-3 py-2 text-xs">
                  <p className="mb-0.5 uppercase tracking-wider text-[hsl(var(--accent))]">Amount</p>
                  {entry.action.amountXLM} XLM
                </div>
                <div className="rounded-lg bg-[hsl(var(--muted)/0.35)] px-3 py-2 text-xs">
                  <p className="mb-0.5 inline-flex items-center gap-1 uppercase tracking-wider text-[hsl(var(--accent))]">
                    <Clock4 aria-hidden="true" className="h-3 w-3" /> Time
                  </p>
                  {timeInfo.isValid && timeInfo.dateTime ? (
                    <time dateTime={timeInfo.dateTime}>{timeInfo.timeOnly}</time>
                  ) : (
                    <time>{timeInfo.timeOnly}</time>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
