import { describe, expect, it } from "vitest";

import type { PolicyConfig } from "@/lib/types/domain";
import {
  mergePolicyImportSections,
  parsePolicyImport,
  previewPolicyImportSections,
  validateMergedPolicyImport,
} from "@/lib/policy/import-export";

const active: PolicyConfig = {
  allowedDomains: ["api.example.com"],
  blockedDomains: ["bad.example.com"],
  allowedTools: ["research"],
  blockedTools: ["shell"],
  perTxCapXLM: 100,
  dailyCapXLM: 500,
  maxToolCallsPerDay: 10,
  riskThreshold: 75,
  allowedHours: { start: 6, end: 23 },
};

const imported: PolicyConfig = {
  ...active,
  allowedDomains: ["api.example.com", "new.example.com"],
  blockedDomains: ["bad.example.com", "new.example.com"],
  allowedTools: ["research", "data"],
  blockedTools: ["shell"],
};

describe("selective policy imports", () => {
  it("returns no merge for an empty selection", () => {
    expect(validateMergedPolicyImport(active, imported, [])).toEqual({
      ok: false,
      errors: ["Select at least one policy rule group."],
    });
  });

  it("merges only selected rule groups", () => {
    const merged = mergePolicyImportSections(active, imported, ["allowedDomains"]);
    expect(merged.allowedDomains).toEqual(imported.allowedDomains);
    expect(merged.blockedDomains).toEqual(active.blockedDomains);
    expect(merged.allowedTools).toEqual(active.allowedTools);
  });

  it("explains and rejects cross-section conflicts", () => {
    const preview = previewPolicyImportSections(active, imported, ["allowedDomains", "blockedDomains"]);
    expect(preview.conflicts).toContain('Domain "new.example.com" is both allowed and blocked.');

    const validation = validateMergedPolicyImport(active, imported, ["allowedDomains", "blockedDomains"]);
    expect(validation.ok).toBe(false);
    if (!validation.ok) {
      expect(validation.errors.join(" ")).toContain("both allowed and blocked");
    }
  });

  it("validates the whole merged policy", () => {
    const result = validateMergedPolicyImport(active, { ...imported, perTxCapXLM: -1 }, ["allowedTools"]);
    expect(result.ok).toBe(true);
  });

  it("rejects an invalid imported section value in the merged whole", () => {
    const result = validateMergedPolicyImport(active, { ...imported, allowedDomains: [] }, ["allowedDomains"]);
    expect(result.ok).toBe(false);
  });

  it("previews added, replaced, and untouched values", () => {
    const preview = previewPolicyImportSections(active, imported, ["allowedDomains"]);
    expect(preview.sections[0]).toEqual({
      section: "allowedDomains",
      status: "replaced",
      added: ["new.example.com"],
      replaced: [],
      untouched: ["api.example.com"],
    });
  });

  it("rejects an invalid policy import file", () => {
    expect(parsePolicyImport({ format: "not-fortexa" }).ok).toBe(false);
  });

  it("provides a reversible two-operation undo snapshot", () => {
    const applied = mergePolicyImportSections(active, imported, ["allowedDomains"]);
    const undone = mergePolicyImportSections(applied, active, ["allowedDomains"]);
    expect(undone.allowedDomains).toEqual(active.allowedDomains);
  });
});
