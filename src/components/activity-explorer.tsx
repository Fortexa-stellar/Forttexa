"use client";

import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";

import { ActivityTimeline } from "@/components/activity-timeline";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AUDIT_DECISION_OPTIONS,
  auditFilterFromInputs,
  buildAuditExportUrl,
  buildAuditTimelineUrl,
} from "@/lib/audit/activity-filters";
import type { AuditEntry } from "@/lib/types/domain";

type AuditApiResponse = {
  entries?: AuditEntry[];
  error?: string;
  pagination?: { nextCursor?: string | null };
};

export function ActivityExplorer({
  initialEntries = [],
  initialNextCursor = null,
}: {
  initialEntries?: AuditEntry[];
  initialNextCursor?: string | null;
}) {
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [decision, setDecision] = useState("");
  const [entries, setEntries] = useState<AuditEntry[]>(initialEntries);
  const [nextCursor, setNextCursor] = useState<string | null>(initialNextCursor);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const didMount = useRef(false);

  const filter = auditFilterFromInputs({ fromDate, toDate, decision });
  const exportHref = buildAuditExportUrl(filter);

  useEffect(() => {
    if (!didMount.current) {
      didMount.current = true;
      return;
    }

    const seq = ++requestSeq.current;
    const nextFilter = auditFilterFromInputs({ fromDate, toDate, decision });

    setLoading(true);
    setLoadingMore(false);
    setError(null);
    setEntries([]);
    setNextCursor(null);

    fetch(buildAuditTimelineUrl(nextFilter))
      .then(async (response) => {
        let payload: AuditApiResponse | null = null;
        try {
          payload = (await response.json()) as AuditApiResponse;
        } catch {
          payload = null;
        }
        if (seq !== requestSeq.current) return;

        if (!response.ok) {
          setError(payload?.error ?? "Could not load audit entries.");
          setEntries([]);
          setNextCursor(null);
          return;
        }

        setEntries(payload?.entries ?? []);
        setNextCursor(payload?.pagination?.nextCursor ?? null);
      })
      .catch(() => {
        if (seq !== requestSeq.current) return;
        setError("Could not load audit entries.");
        setEntries([]);
        setNextCursor(null);
      })
      .finally(() => {
        if (seq === requestSeq.current) setLoading(false);
      });

    return () => {
      requestSeq.current += 1;
    };
  }, [fromDate, toDate, decision]);

  function handleLoadMore() {
    if (!nextCursor || loading || loadingMore) return;

    const seq = requestSeq.current;
    const cursor = nextCursor;
    const currentFilter = auditFilterFromInputs({ fromDate, toDate, decision });

    setLoadingMore(true);
    fetch(buildAuditTimelineUrl(currentFilter, { cursor }))
      .then(async (response) => {
        let payload: AuditApiResponse | null = null;
        try {
          payload = (await response.json()) as AuditApiResponse;
        } catch {
          payload = null;
        }
        // A filter change bumps requestSeq; drop the late page from the old filter.
        if (seq !== requestSeq.current) return;

        if (!response.ok) {
          setError(payload?.error ?? "Could not load more audit entries.");
          return;
        }

        const incoming = payload?.entries ?? [];
        setEntries((previous) => {
          const seen = new Set(previous.map((entry) => entry.id));
          return [...previous, ...incoming.filter((entry) => !seen.has(entry.id))];
        });
        setNextCursor(payload?.pagination?.nextCursor ?? null);
      })
      .catch(() => {
        if (seq !== requestSeq.current) return;
        setError("Could not load more audit entries.");
      })
      .finally(() => {
        if (seq === requestSeq.current) setLoadingMore(false);
      });
  }

  return (
    <div className="space-y-4">
      <div className="surface grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4 lg:items-end">
        <label className="space-y-1 text-xs text-[hsl(var(--muted-foreground))]">
          <span>From (UTC)</span>
          <Input
            type="date"
            aria-label="From date (UTC)"
            value={fromDate}
            onChange={(event) => setFromDate(event.target.value)}
          />
        </label>
        <label className="space-y-1 text-xs text-[hsl(var(--muted-foreground))]">
          <span>To (UTC)</span>
          <Input
            type="date"
            aria-label="To date (UTC)"
            value={toDate}
            onChange={(event) => setToDate(event.target.value)}
          />
        </label>
        <label className="space-y-1 text-xs text-[hsl(var(--muted-foreground))]">
          <span>Decision</span>
          <select
            aria-label="Decision"
            className="flex h-10 w-full rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.5)] px-3 py-2 text-sm text-[hsl(var(--foreground))] focus-visible:border-[hsl(var(--accent)/0.4)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring)/0.5)]"
            value={decision}
            onChange={(event) => setDecision(event.target.value)}
          >
            <option value="">All decisions</option>
            {AUDIT_DECISION_OPTIONS.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <a
          href={exportHref}
          download
          className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-[hsl(var(--border))] px-4 text-sm font-medium text-[hsl(var(--foreground))] transition hover:border-[hsl(var(--accent)/0.4)] hover:bg-[hsl(var(--accent)/0.06)]"
        >
          <Download aria-hidden="true" className="h-4 w-4" />
          Export CSV
        </a>
      </div>

      {error ? (
        <p role="alert" className="rounded-xl border border-[hsl(var(--danger)/0.35)] bg-[hsl(var(--danger)/0.12)] px-4 py-3 text-sm text-rose-200">
          {error}
        </p>
      ) : null}

      {loading ? (
        <p role="status" className="py-6 text-center text-sm text-[hsl(var(--muted-foreground))]">
          Loading audit entries...
        </p>
      ) : (
        <ActivityTimeline entries={entries} />
      )}

      {nextCursor && !loading ? (
        <div className="flex justify-center">
          <Button type="button" variant="secondary" onClick={handleLoadMore} disabled={loadingMore}>
            {loadingMore ? "Loading more..." : "Load more"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
