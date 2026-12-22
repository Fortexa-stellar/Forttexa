import { isValidStellarAccount } from "@/lib/auth/stellar-account";
import { MEMO_MAX_BYTES } from "@/lib/stellar/memo";

/** Upper bound on destinations kept in one policy draft. */
export const MEMO_DESTINATION_MAX_ENTRIES = 200;

export type MemoDestinationIssueCode = "invalid_account" | "duplicate" | "limit_reached";

export type MemoDestinationIssue = {
  code: MemoDestinationIssueCode;
  /** The raw token the user supplied (canonicalized when valid). */
  input: string;
  /** Safe inline message for the editor. */
  message: string;
};

export type MemoDestinationBatchResult = {
  /** Canonical destinations that were added by this batch, in order. */
  added: string[];
  /** The full destination list after applying the batch. */
  destinations: string[];
  /** Invalid, duplicate or over-limit entries that were not added. */
  rejected: MemoDestinationIssue[];
};

/** Canonical form used for comparison and storage: trim + uppercase. */
export function canonicalizeMemoDestination(raw: string): string {
  return raw.trim().toUpperCase();
}

/**
 * Full account validation: 56-char G address with a valid StrKey checksum.
 * Case and surrounding whitespace are ignored.
 */
export function isValidMemoDestination(raw: string): boolean {
  return isValidStellarAccount(canonicalizeMemoDestination(raw));
}

/** Split a paste block on new lines, commas, semicolons and whitespace. */
export function tokenizeMemoDestinations(input: string): string[] {
  return input
    .split(/[\s,;]+/u)
    .map((token) => token.trim())
    .filter(Boolean);
}

/**
 * Apply a pasted batch to an existing draft list. Valid new accounts are
 * canonicalized and appended in order; duplicates (against the existing list
 * or earlier in the batch) and invalid accounts are reported inline and not
 * added. Nothing here saves the policy.
 */
export function applyMemoDestinationBatch(
  existing: string[],
  input: string,
): MemoDestinationBatchResult {
  const destinations = existing.map(canonicalizeMemoDestination);
  const seen = new Set(destinations);
  const added: string[] = [];
  const rejected: MemoDestinationIssue[] = [];

  for (const raw of tokenizeMemoDestinations(input)) {
    const canonical = canonicalizeMemoDestination(raw);

    if (!isValidMemoDestination(canonical)) {
      rejected.push({
        code: "invalid_account",
        input: raw,
        message: `Not a valid Stellar account: ${raw}`,
      });
      continue;
    }

    if (seen.has(canonical)) {
      rejected.push({
        code: "duplicate",
        input: canonical,
        message: `Duplicate destination ignored: ${canonical}`,
      });
      continue;
    }

    if (destinations.length >= MEMO_DESTINATION_MAX_ENTRIES) {
      rejected.push({
        code: "limit_reached",
        input: canonical,
        message: `Destination limit reached (${MEMO_DESTINATION_MAX_ENTRIES}).`,
      });
      continue;
    }

    seen.add(canonical);
    destinations.push(canonical);
    added.push(canonical);
  }

  return { added, destinations, rejected };
}

/** Remove one destination from the draft list (canonical comparison). */
export function removeMemoDestination(existing: string[], destination: string): string[] {
  const target = canonicalizeMemoDestination(destination);
  return existing.filter((entry) => canonicalizeMemoDestination(entry) !== target);
}

/** Additions and removals between two memo-required lists, order preserved. */
export function diffMemoDestinations(
  before: string[] | undefined,
  after: string[] | undefined,
): { added: string[]; removed: string[] } {
  const beforeSet = new Set((before ?? []).map(canonicalizeMemoDestination));
  const afterSet = new Set((after ?? []).map(canonicalizeMemoDestination));
  return {
    added: (after ?? []).filter((entry) => !beforeSet.has(canonicalizeMemoDestination(entry))),
    removed: (before ?? []).filter((entry) => !afterSet.has(canonicalizeMemoDestination(entry))),
  };
}

export type MemoRuleExample = {
  destination: string;
  listed: boolean;
  /** Human-readable description of the existing rule. Never sends a payment. */
  rule: string;
};

/**
 * Describe what the existing memo rule means for one selected destination.
 * This is a pure preview: no payment is built, simulated or submitted, and
 * nothing is logged or persisted.
 */
export function describeMemoRuleExample(
  destination: string,
  policy: { memoRequiredDestinations?: string[] } | null | undefined,
): MemoRuleExample {
  const canonical = canonicalizeMemoDestination(destination);
  const listed = Boolean(
    canonical &&
      (policy?.memoRequiredDestinations ?? [])
        .map(canonicalizeMemoDestination)
        .includes(canonical),
  );

  if (!canonical) {
    return {
      destination: canonical,
      listed: false,
      rule: "Select a destination to preview the memo rule.",
    };
  }

  if (!isValidMemoDestination(canonical)) {
    return {
      destination: canonical,
      listed,
      rule: "This is not a valid Stellar account, so the memo rule cannot apply to it.",
    };
  }

  if (listed) {
    return {
      destination: canonical,
      listed,
      rule: `Payments to ${canonical} without a memo are blocked with MEMO_REQUIRED_MISSING. Add a text memo of up to ${MEMO_MAX_BYTES.text} UTF-8 bytes before submitting. This preview does not send a payment.`,
    };
  }

  return {
    destination: canonical,
    listed,
    rule: `${canonical} is not in the memo-required list. Add it above to require a memo for payments to this account.`,
  };
}
