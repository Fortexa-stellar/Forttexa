"use client";

import { useEffect, useRef, useState } from "react";

type ExportState = "idle" | "exporting" | "complete" | "truncated" | "cancelled" | "error";

function exportUrl(fromDate: string, toDate: string) {
  const params = new URLSearchParams();
  if (fromDate) params.set("from", `${fromDate}T00:00:00.000Z`);
  if (toDate) params.set("to", `${toDate}T23:59:59.999Z`);
  return `/api/audit/export/period?${params.toString()}`;
}

export function ActivityPeriodExport() {
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [state, setState] = useState<ExportState>("idle");
  const [message, setMessage] = useState("");
  const abortController = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      abortController.current?.abort();
    },
    [],
  );

  async function startExport() {
    const controller = new AbortController();
    abortController.current = controller;
    setState("exporting");
    setMessage("Preparing your redacted activity export.");

    try {
      const response = await fetch(exportUrl(fromDate, toDate), {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "The activity export could not be completed.");
      }

      const reader = response.body?.getReader();
      if (!reader) throw new Error("The browser could not read the export stream.");

      const chunks: BlobPart[] = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const chunk = new Uint8Array(value.byteLength);
          chunk.set(value);
          chunks.push(chunk.buffer);
        }
      }

      const blob = new Blob(chunks, { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = response.headers.get("Content-Disposition")?.match(/filename=([^;]+)/)?.[1] ??
        "fortexa-activity-period.csv";
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);

      const rowCount = Number(response.headers.get("X-Audit-Export-Count") ?? "0");
      const truncated = response.headers.get("X-Audit-Export-Truncated") === "true";
      setState(truncated ? "truncated" : "complete");
      setMessage(
        truncated
          ? `Downloaded the first ${rowCount.toLocaleString()} rows. The export reached its fixed limit; narrow the date range for a complete file.`
          : `Download complete: ${rowCount.toLocaleString()} rows.`,
      );
    } catch (error) {
      if (controller.signal.aborted) {
        setState("cancelled");
        setMessage("Export cancelled.");
      } else {
        setState("error");
        setMessage(error instanceof Error ? error.message : "The activity export failed.");
      }
    } finally {
      if (abortController.current === controller) abortController.current = null;
    }
  }

  function cancelExport() {
    abortController.current?.abort();
  }

  return (
    <section
      className="mb-6 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.15)] p-4"
      aria-labelledby="activity-export-heading"
    >
      <h2 id="activity-export-heading" className="font-semibold">
        Export activity period
      </h2>
      <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))]">
        Downloads a redacted CSV containing decisions, domains, action names, amounts, and timestamps only.
        Dates use UTC. Exports are capped at 10,000 rows.
      </p>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm">
          From (UTC)
          <input
            type="date"
            value={fromDate}
            onChange={(event) => setFromDate(event.target.value)}
            className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2"
          />
        </label>
        <label className="grid gap-1 text-sm">
          To (UTC)
          <input
            type="date"
            value={toDate}
            onChange={(event) => setToDate(event.target.value)}
            className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2"
          />
        </label>
        {state === "exporting" ? (
          <button
            type="button"
            onClick={cancelExport}
            className="rounded-md border border-[hsl(var(--border))] px-4 py-2 text-sm"
          >
            Cancel export
          </button>
        ) : (
          <button
            type="button"
            onClick={startExport}
            className="rounded-md bg-[hsl(var(--accent))] px-4 py-2 text-sm font-medium text-black"
          >
            Download CSV
          </button>
        )}
      </div>
      {message ? (
        <p
          className={`mt-3 text-sm ${state === "error" || state === "truncated" ? "text-amber-300" : "text-[hsl(var(--muted-foreground))]"}`}
          role={state === "error" ? "alert" : "status"}
          aria-live="polite"
        >
          {message}
        </p>
      ) : null}
    </section>
  );
}
