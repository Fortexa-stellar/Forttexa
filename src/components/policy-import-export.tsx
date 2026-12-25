"use client";

import { useEffect, useRef, useState } from "react";
import { Download, Upload } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { PolicyConfig } from "@/lib/types/domain";
import { parsePolicyImport, policyImportMatchesActive, type PolicyExport } from "@/lib/policy/import-export";
import { generatePolicyDiff, groupDiffChanges } from "@/lib/validation/diff";
import {
  buildPortableSettingsExport,
  hasSensitiveField,
  parsePortableSettingsExport,
  type PortableSettingsExport,
} from "@/lib/settings/save-safety";

interface PolicyImportExportProps {
  currentPolicy: PolicyConfig | null;
  currentVersion: number | null;
  onImportApproved: (document: PolicyExport) => Promise<void>;
  isOperator: boolean;
  isLoading: boolean;
}

type ImportState =
  | { status: "idle" }
  | { status: "validating"; content: string }
  | { status: "error"; error: string }
  | {
      status: "diff_preview";
      document: PolicyExport;
      activePolicy: PolicyConfig;
      fileIdentity: string;
      baselineVersion: number;
      jsonContent: string;
      simulation?: SimulationPreview | null;
      stale: boolean;
    }
  | {
      status: "export_preview";
      document: PortableSettingsExport;
      excludedPaths: string[];
      roundTripValid: boolean;
    };

interface SimulationPreview {
  policyVersion: number;
  report: {
    cases: Array<{
      id: string;
      label: string;
      source: string;
      current: { decision: string; triggeredPolicies: Array<{ code: string }> };
      proposed: { decision: string; triggeredPolicies: Array<{ code: string }> };
      changed: boolean;
    }>;
    summary: {
      total: number;
      changed: number;
      currentCounts: Record<string, number>;
      proposedCounts: Record<string, number>;
    };
  };
  changedByDecision: Array<{
    from: string;
    to: string;
    cases: Array<{
      id: string;
      label: string;
      source: string;
      currentRuleCodes: string[];
      proposedRuleCodes: string[];
    }>;
  }>;
}

export function PolicyImportExport({
  currentPolicy,
  currentVersion,
  onImportApproved,
  isOperator,
  isLoading,
}: PolicyImportExportProps) {
  const [importState, setImportState] = useState<ImportState>({ status: "idle" });
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  /**
   * Export the active policy as JSON
   */
  async function loadActivePolicy(): Promise<{ policy: PolicyConfig; version: number }> {
    const response = await fetch("/api/policy", { cache: "no-store" });
    if (!response.ok) throw new Error("Failed to load the active policy.");
    const active = await response.json() as { policy?: PolicyConfig; version?: number };
    if (!active.policy || typeof active.version !== "number") {
      throw new Error("Active policy is unavailable.");
    }
    return { policy: active.policy, version: active.version };
  }

  async function exportPolicy() {
    try {
      const active = await loadActivePolicy();
      const built = buildPortableSettingsExport(active.policy, active.version);
      const roundTrip = parsePortableSettingsExport(built.document);
      if (!roundTrip.ok) {
        throw new Error(`Export round-trip validation failed: ${roundTrip.error}`);
      }
      setImportState({
        status: "export_preview",
        document: built.document,
        excludedPaths: built.excludedPaths,
        roundTripValid: true,
      });
    } catch (error) {
      setImportState({ status: "error", error: error instanceof Error ? error.message : "Export failed." });
    }
  }

  function downloadExport() {
    if (importState.status !== "export_preview" || !importState.roundTripValid) return;
    try {
      const json = JSON.stringify(importState.document, null, 2);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `fortexa-settings-v${importState.document.settings.policyVersion}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (error) {
      setImportState({ status: "error", error: error instanceof Error ? error.message : "Export failed." });
    }
  }

  /**
   * Run a read-only simulation of the candidate policy against the active
   * policy using the seeded scenarios, with audit sampling off.
   */
  async function runSimulationPreview(
    document: PolicyExport,
    activePolicy: PolicyConfig,
    activeVersion: number,
  ): Promise<SimulationPreview | null> {
    try {
      const response = await fetch("/api/policy/simulate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          policy: document.policy,
          includeAudit: false,
        }),
      });

      if (!response.ok) {
        return null;
      }

      const payload = await response.json() as {
        report: SimulationPreview["report"];
        policyVersion?: number;
      };

      return {
        policyVersion: payload.policyVersion ?? activeVersion,
        report: payload.report,
        changedByDecision: groupByDecisionChange(payload.report.cases),
      };
    } catch {
      return null;
    }
  }

  /**
   * Detect when the baseline policy version changes while a preview is shown,
   * and mark the simulation results as stale so the operator knows to refresh.
   */
  useEffect(() => {
    if (importState.status !== "diff_preview") return;

    const baselineVersion = importState.baselineVersion;

    let cancelled = false;
    const timer: ReturnType<typeof setTimeout> = setInterval(checkBaseline, 5000);

    async function checkBaseline() {
      try {
        const response = await fetch("/api/policy", { cache: "no-store" });
        if (!response.ok) return;
        const active = (await response.json()) as { version?: number };
        if (
          !cancelled &&
          typeof active.version === "number" &&
          active.version !== baselineVersion
        ) {
          setImportState((prev) =>
            prev.status === "diff_preview"
              ? { ...prev, stale: true }
              : prev,
          );
        }
      } catch {
        // Ignore network errors during baseline checks.
      }
    }

    checkBaseline();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [importState.status]);

  /**
   * Validate and parse imported JSON
   */
  function handleFileSelect(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const content = e.target?.result as string;
        setImportState({ status: "validating", content });

        // Parse JSON
        let parsed: unknown;
        try {
          parsed = JSON.parse(content);
        } catch (err) {
          setImportState({
            status: "error",
            error: `Invalid JSON: ${err instanceof Error ? err.message : "Unknown parse error"}`,
          });
          return;
        }

        if (hasSensitiveField(parsed)) {
          setImportState({ status: "error", error: "Policy contains a sensitive field and cannot be saved." });
          return;
        }

        if (parsed && typeof parsed === "object" && "format" in parsed && parsed.format === "fortexa-settings-export") {
          const portable = parsePortableSettingsExport(parsed);
          if (!portable.ok) {
            setImportState({ status: "error", error: portable.error });
            return;
          }
          const { policy, policyVersion } = portable.document.settings;
          parsed = { format: "fortexa-policy-export", active: true, version: policyVersion, policy };
        }
        const result = parsePolicyImport(parsed);
        if (!result.ok) {
          setImportState({ status: "error", error: result.error });
          return;
        }

        const active = await loadActivePolicy();
        const mismatch = policyImportMatchesActive(result.document, active);
        if (mismatch) {
          setImportState({ status: "error", error: mismatch });
          return;
        }

        const fileIdentity = computeFileIdentity(content);

        // Run the simulation preview with audit sampling off.
        const simulation = await runSimulationPreview(result.document, active.policy, active.version);

        setImportState({
          status: "diff_preview",
          document: result.document,
          activePolicy: active.policy,
          fileIdentity,
          baselineVersion: active.version,
          jsonContent: content,
          simulation,
          stale: false,
        });
      } catch (err) {
        setImportState({
          status: "error",
          error: err instanceof Error ? err.message : "Unknown error during import",
        });
      }
    };

    reader.onerror = () => {
      setImportState({
        status: "error",
        error: "Failed to read file",
      });
    };

    reader.readAsText(file);

    // Reset input
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }

  /**
   * Approve and save the imported policy
   */
  async function approveImport() {
    if (importState.status !== "diff_preview") return;

    setImporting(true);
    try {
      await onImportApproved(importState.document);
      setImportState({ status: "idle" });
    } catch (error) {
      setImportState({ status: "error", error: error instanceof Error ? error.message : "Import failed." });
    } finally {
      setImporting(false);
    }
  }

  /**
   * Cancel import and return to idle state
   */
  function cancelImport() {
    setImportState({ status: "idle" });
  }

  // Idle state: show export and import buttons
  if (importState.status === "idle") {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Policy Import / Export</CardTitle>
          <CardDescription>
            Export the active policy as JSON or import a new policy with validation.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3">
          <Button
            onClick={exportPolicy}
            disabled={!currentPolicy || currentVersion === null || isLoading}
            variant="outline"
            className="gap-2"
          >
            <Download className="h-4 w-4" />
            Preview Settings Export
          </Button>

          <Button
            onClick={() => fileInputRef.current?.click()}
            disabled={!isOperator || isLoading}
            variant="outline"
            className="gap-2"
            title={!isOperator ? "Viewer role cannot import policies" : undefined}
          >
            <Upload className="h-4 w-4" />
            Import Policy
          </Button>

          <input
            ref={fileInputRef}
            type="file"
            accept="application/json"
            onChange={handleFileSelect}
            className="hidden"
            aria-label="Import policy JSON file"
          />
        </CardContent>
      </Card>
    );
  }

  // Validating state: show loading indicator
  if (importState.status === "validating") {
    return (
      <Card className="border-blue-500/40 bg-blue-500/10">
        <CardContent className="pt-6">
          <p className="text-sm text-blue-400">Validating policy JSON...</p>
        </CardContent>
      </Card>
    );
  }

  // Error state: show validation errors
  if (importState.status === "error") {
    return (
      <Card className="border-red-500/40">
        <CardHeader>
          <CardTitle className="text-red-400">Policy Transfer Failed</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <Alert className="border-red-500/40 bg-red-500/10">
            <AlertTitle>Validation Error</AlertTitle>
            <AlertDescription>
              <pre className="whitespace-pre-wrap break-words text-xs">
                {importState.error}
              </pre>
            </AlertDescription>
          </Alert>
          <Button onClick={cancelImport} variant="outline">
            Close
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (importState.status === "export_preview") {
    return (
      <Card className="border-emerald-500/40 bg-emerald-500/5">
        <CardHeader>
          <CardTitle>Settings Export Preview</CardTitle>
          <CardDescription>
            Review the portable file before download. Round-trip validation passed.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {importState.excludedPaths.length > 0 ? (
            <Alert>
              <AlertTitle>Excluded paths</AlertTitle>
              <AlertDescription>
                <ul className="list-disc pl-5 text-xs">
                  {importState.excludedPaths.map((path) => (
                    <li key={path} className="font-mono">{path}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : (
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              No unsupported or sensitive fields were excluded.
            </p>
          )}
          <pre
            className="max-h-72 overflow-auto rounded bg-[hsl(var(--muted)/0.4)] p-3 text-xs"
            aria-label="Settings export JSON preview"
          >
            {JSON.stringify(importState.document, null, 2)}
          </pre>
          <div className="flex gap-2">
            <Button onClick={downloadExport} disabled={!importState.roundTripValid} className="gap-2">
              <Download className="h-4 w-4" />
              Download validated export
            </Button>
            <Button onClick={cancelImport} variant="outline">Cancel</Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  // Diff preview state: show changes before saving
  if (importState.status === "diff_preview") {
    const diff = generatePolicyDiff(importState.activePolicy, importState.document.policy);
    const grouped = groupDiffChanges(diff);
    const simulation = importState.simulation;
    const isStale = importState.stale;

    return (
      <Card className="border-amber-500/40 bg-amber-500/5">
        <CardHeader>
          <CardTitle>Review Changes</CardTitle>
          <CardDescription>
            The imported policy will make {diff.changes.length} change(s). Review them below before
            proceeding.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Summary stats */}
          <div className="flex flex-wrap gap-3 text-sm">
            {diff.summary.added > 0 && (
              <span className="rounded-lg bg-emerald-500/15 px-3 py-1 text-emerald-400">
                Added: <span className="font-semibold">{diff.summary.added}</span>
              </span>
            )}
            {diff.summary.removed > 0 && (
              <span className="rounded-lg bg-red-500/15 px-3 py-1 text-red-400">
                Removed: <span className="font-semibold">{diff.summary.removed}</span>
              </span>
            )}
            {diff.summary.modified > 0 && (
              <span className="rounded-lg bg-amber-500/15 px-3 py-1 text-amber-400">
                Modified: <span className="font-semibold">{diff.summary.modified}</span>
              </span>
            )}
          </div>

          {/* Simulation preview */}
          {simulation && (
            <section className={`border border-[hsl(var(--border))]/50 rounded-lg p-4 bg-[hsl(var(--muted))/0.3] ${isStale ? "border-red-500/40 bg-red-500/10" : ""}`}>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))] mb-3">
                Payment decision preview (read-only)
              </h3>
              {isStale && (
                <p className="text-xs text-red-500 font-medium mb-1">
                  Simulation results are stale — the imported file or baseline
                  policy has changed. Re-select the file to regenerate.
                </p>
              )}
              <p className="text-xs text-[hsl(var(--muted-foreground))] mb-3">
                Evaluated {simulation.report.summary.total} seeded scenarios against the active policy
                (v{simulation.policyVersion}) with audit sampling off.{" "}
                <span className="font-semibold">{simulation.report.summary.changed}</span>
                scenario(s) would change decision.
              </p>

              {simulation.changedByDecision.length === 0 ? (
                <p className="text-xs text-[hsl(var(--muted-foreground))]">No payment decisions would change.</p>
              ) : (
                <div className="space-y-2">
                  {simulation.changedByDecision.map((group) => (
                    <div key={`${group.from}→${group.to}`} className="rounded border border-[hsl(var(--border))]/50 p-3">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-xs font-medium text-[hsl(var(--muted-foreground))] uppercase">
                          {group.from.replace("_", " ")}
                        </span>
                        <span className="text-[hsl(var(--accent-foreground))] bg-[hsl(var(--accent))/15] px-2 py-0.5 rounded text-[hsl(var(--accent-foreground))] text-xs font-semibold">
                          →
                        </span>
                        <span className="text-xs font-medium text-[hsl(var(--muted-foreground))] uppercase">
                          {group.to.replace("_", " ")}
                        </span>
                      </div>
                      <ul className="space-y-1 text-xs">
                        {group.cases.map((c) => (
                          <li key={c.id} className="flex flex-col gap-1">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-[hsl(var(--muted-foreground))]">{c.label}</span>
                              <span className="text-[hsl(var(--muted-foreground))] opacity-70">({c.source})</span>
                            </div>
                            <div className="ml-2 flex flex-col gap-0.5">
                              <div className="flex gap-2">
                                <span className="text-[hsl(var(--muted-foreground))] text-[10px]">Current rules:</span>
                                <span className="font-mono text-[10px] text-[hsl(var(--foreground))]">
                                  {c.currentRuleCodes.join(", ") || "none"}
                                </span>
                              </div>
                              <div className="flex gap-2">
                                <span className="text-[hsl(var(--muted-foreground))] text-[10px]">Proposed rules:</span>
                                <span className="font-mono text-[10px] text-[hsl(var(--foreground))]">
                                  {c.proposedRuleCodes.join(", ") || "none"}
                                </span>
                              </div>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Grouped changes */}
          <div className="space-y-4">
            {Object.entries(grouped).map(([category, changes]) => (
              <div key={category} className="space-y-2">
                <p className="text-sm font-semibold text-[hsl(var(--muted-foreground))]">
                  {category}
                </p>
                <ul className="space-y-1 ml-2 border-l border-[hsl(var(--border))] pl-3">
                  {changes.map((change, idx) => (
                    <li
                      key={idx}
                      className={`text-xs font-mono rounded px-2 py-1 ${getChangeStyle(
                        change.type
                      )}`}
                    >
                      {getChangeIcon(change.type)} {formatChange(change)}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>

          {/* JSON preview (optional, collapsible) */}
          <details className="mt-4 text-xs">
            <summary className="cursor-pointer text-[hsl(var(--muted-foreground))] hover:text-foreground">
              View raw JSON
            </summary>
            <pre className="mt-2 overflow-auto rounded bg-[hsl(var(--muted)/0.4)] p-2 text-xs max-h-48">
              {importState.jsonContent}
            </pre>
          </details>

          {/* Action buttons */}
          <div className="flex gap-2 pt-4">
            <Button
              onClick={approveImport}
              disabled={importing || !isOperator || isStale}
              className="gap-2"
            >
              {importing ? "Importing..." : "Import & Save"}
            </Button>
            <Button onClick={cancelImport} variant="outline" disabled={importing}>
              Cancel
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  return null;
}

// ── Helper functions (exported for testing) ────────────────────────────────────────────────

export function computeFileIdentity(content: string): string {
  let hash = 0;
  for (let i = 0; i < content.length; i++) {
    const char = content.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0;
  }
  return String(hash);
}

export function groupByDecisionChange(cases: SimulationPreview["report"]["cases"]): SimulationPreview["changedByDecision"] {
  const grouped = new Map<string, SimulationPreview["changedByDecision"][number]>();

  for (const c of cases) {
    if (!c.changed) continue;
    const key = `${c.current.decision}→${c.proposed.decision}`;
    let group = grouped.get(key);
    if (!group) {
      group = {
        from: c.current.decision,
        to: c.proposed.decision,
        cases: [],
      };
      grouped.set(key, group);
    }
    group.cases.push({
      id: c.id,
      label: c.label,
      source: c.source,
      currentRuleCodes: c.current.triggeredPolicies.map((p) => p.code),
      proposedRuleCodes: c.proposed.triggeredPolicies.map((p) => p.code),
    });
  }

  return Array.from(grouped.values());
}

function getChangeStyle(type: string): string {
  const styles: Record<string, string> = {
    added: "bg-emerald-500/15 text-emerald-400",
    removed: "bg-red-500/15 text-red-400",
    modified: "bg-amber-500/15 text-amber-400",
    unchanged: "text-[hsl(var(--muted-foreground))]",
  };
  return styles[type] || styles.unchanged;
}

function getChangeIcon(type: string): string {
  const icons: Record<string, string> = {
    added: "➕",
    removed: "➖",
    modified: "🔄",
    unchanged: "✓",
  };
  return icons[type] || "•";
}

function formatChange(change: ReturnType<typeof generatePolicyDiff>["changes"][0]): string {
  const path = change.path.replace(/\[\w+\]$/, "");

  switch (change.type) {
    case "added":
      return `${path}: added "${change.newValue}"`;
    case "removed":
      return `${path}: removed "${change.oldValue}"`;
    case "modified":
      return `${path}: ${change.oldValue} → ${change.newValue}`;
    case "unchanged":
      return `${path}: no change`;
  }
}
