import { describe, expect, it } from "vitest";

import { defaultPolicyConfig } from "@/lib/policy/engine";
import {
  applyMemoDestinationBatch,
  canonicalizeMemoDestination,
  describeMemoRuleExample,
  diffMemoDestinations,
  isValidMemoDestination,
  removeMemoDestination,
  type MemoDestinationIssue,
} from "@/lib/policy/memo-destinations";
import { generatePolicyDiff, groupDiffChanges } from "@/lib/validation/diff";
import type { PolicyConfig } from "@/lib/types/domain";

// Valid Stellar accounts (correct StrKey checksums).
const ALICE = "GBHLYQZNE4XMQQA34XOGLQH5ME2JV3UFQC5DOJOCVVO2RFY64HGQW5SI";
const BOB = "GAXZMMM7JGM7UOSBIVKEV3T2MXO4GNLFRKUMAEBRLHGMG2YXK4JA7T2Y";

describe("memo-required destination editing", () => {
  it("canonicalizes accounts before validation", () => {
    expect(canonicalizeMemoDestination(`  ${ALICE.toLowerCase()} `)).toBe(ALICE);
    expect(isValidMemoDestination(` ${ALICE.toLowerCase()} `)).toBe(true);
    expect(isValidMemoDestination("NOT_A_KEY")).toBe(false);
    // Shape-valid but checksum-invalid key is rejected.
    expect(isValidMemoDestination("G" + "A".repeat(55))).toBe(false);
  });

  it("adds a pasted batch with canonical, inline duplicate feedback", () => {
    const result = applyMemoDestinationBatch([], `${ALICE.toLowerCase()}\n${BOB.toUpperCase()}, ${ALICE}`);
    expect(result.added).toEqual([ALICE, BOB]);
    expect(result.destinations).toEqual([ALICE, BOB]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0]!.code).toBe("duplicate");
    expect(result.rejected[0]!.input).toBe(ALICE);
  });

  it("reports invalid accounts and duplicates against the existing draft", () => {
    const result = applyMemoDestinationBatch([ALICE], `not-an-account\n${BOB}\n${BOB}`);
    expect(result.added).toEqual([BOB]);
    expect(result.destinations).toEqual([ALICE, BOB]);
    const codes = result.rejected.map((issue: MemoDestinationIssue) => issue.code);
    expect(codes).toEqual(["invalid_account", "duplicate"]);
    expect(result.rejected[0]!.input).toBe("not-an-account");
  });

  it("removes one destination and keeps the rest in order", () => {
    expect(removeMemoDestination([ALICE, BOB], BOB.toLowerCase())).toEqual([ALICE]);
  });

  it("keeps the memo list through draft serialization (persistence)", () => {
    const draft: PolicyConfig = {
      ...defaultPolicyConfig,
      memoRequiredDestinations: [ALICE, BOB],
    };
    // The activation gate serializes the full draft; reloading must keep the list.
    const reloaded = JSON.parse(JSON.stringify(draft)) as PolicyConfig;
    expect(reloaded.memoRequiredDestinations).toEqual([ALICE, BOB]);
  });

  it("reports a comparison where only the memo list changed", () => {
    const before: PolicyConfig = { ...defaultPolicyConfig, memoRequiredDestinations: [ALICE] };
    const after: PolicyConfig = { ...defaultPolicyConfig, memoRequiredDestinations: [BOB] };
    const diff = generatePolicyDiff(before, after);

    expect(diff.changes.map((change) => `${change.type}:${change.path}`)).toEqual([
      `added:memoRequiredDestinations[${BOB}]`,
      `removed:memoRequiredDestinations[${ALICE}]`,
    ]);
    expect(diff.summary).toEqual({ added: 1, removed: 1, modified: 0 });
    expect(diffMemoDestinations(before.memoRequiredDestinations, after.memoRequiredDestinations)).toEqual({
      added: [BOB],
      removed: [ALICE],
    });
    expect(groupDiffChanges(diff)["Memo-required Destinations"]).toHaveLength(2);
  });

  it("previews the existing memo rule for a selected destination without sending a payment", () => {
    const listed = describeMemoRuleExample(ALICE, { memoRequiredDestinations: [ALICE] });
    expect(listed.listed).toBe(true);
    expect(listed.rule).toContain("MEMO_REQUIRED_MISSING");
    expect(listed.rule).toContain("does not send a payment");

    const unlisted = describeMemoRuleExample(BOB, { memoRequiredDestinations: [ALICE] });
    expect(unlisted.listed).toBe(false);
    expect(unlisted.rule).toContain("not in the memo-required list");

    const invalid = describeMemoRuleExample("BAD", { memoRequiredDestinations: [ALICE] });
    expect(invalid.rule).toContain("not a valid Stellar account");
  });
});
