import { createHash } from "node:crypto";

import type { AuditEntry } from "@/lib/types/domain";

export const GENESIS_HASH = "0".repeat(64);

export const DEFAULT_MAX_CHAIN_ROWS = 10000;

export class AuditChainError extends Error {
  code: string;
  details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "AuditChainError";
    this.code = code;
    this.details = details;
  }
}

export type ChainBoundaries = {
  genesisHash: string;
  headHash: string;
  count: number;
};

export type ChainVerificationResult =
  | { valid: true; checkedCount: number; legacyCount: number }
  | {
      valid: false;
      reason: string;
      entryId?: string;
      index?: number;
      checkedCount: number;
      legacyCount: number;
    };

export type VerifiedChain = {
  result: ChainVerificationResult;
  boundaries: ChainBoundaries;
};

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(obj)
        .sort()
        .map((key) => [key, canonicalize(obj[key])]),
    );
  }
  return value ?? null;
}

export function computeEntryHash(
  entry: Omit<AuditEntry, "entryHash"> & { previousHash: string },
): string {
  const input = {
    id: entry.id,
    timestamp: entry.timestamp,
    action: entry.action,
    decision: entry.decision,
    explanation: entry.explanation,
    triggeredPolicies: entry.triggeredPolicies,
    riskFindings: entry.riskFindings,
    stellarTxHash: entry.stellarTxHash ?? null,
    previousHash: entry.previousHash,
  };

  return createHash("sha256").update(JSON.stringify(canonicalize(input)), "utf8").digest("hex");
}

export function verifyHashChain(rows: Array<AuditEntry>): ChainVerificationResult {
  const sorted = [...rows].sort((a, b) =>
    String(a.timestamp).localeCompare(String(b.timestamp)),
  );

  let checkedCount = 0;
  let legacyCount = 0;
  let previousHashedHash: string | null = null; // hash of last hashed entry
  let hasHashed = false;

  for (let i = 0; i < sorted.length; i++) {
    const entry = sorted[i]!;
    const isLegacy = !entry.entryHash || !entry.previousHash;

    if (isLegacy) {
      legacyCount += 1;
      continue;
    }

    // Determine expected previous hash
    const expectedPrevious = hasHashed ? previousHashedHash! : GENESIS_HASH;

    if (entry.previousHash !== expectedPrevious) {
      return {
        valid: false,
        reason: "previousHash mismatch",
        entryId: entry.id,
        index: i,
        checkedCount,
        legacyCount,
      };
    }

    const recomputed = computeEntryHash({
      ...entry,
      previousHash: entry.previousHash!,
    } as Omit<AuditEntry, "entryHash"> & { previousHash: string });

    if (recomputed !== entry.entryHash) {
      return {
        valid: false,
        reason: "entryHash mismatch",
        entryId: entry.id,
        index: i,
        checkedCount,
        legacyCount,
      };
    }

    checkedCount += 1;
    hasHashed = true;
    previousHashedHash = entry.entryHash!;
  }

  return { valid: true, checkedCount, legacyCount };
}

export function verifyAuditChain(
  entries: AuditEntry[],
  options: { boundaries?: ChainBoundaries; maxRows?: number } = {},
): VerifiedChain {
  const maxRows = options.maxRows ?? DEFAULT_MAX_CHAIN_ROWS;
  if (entries.length > maxRows) {
    throw new AuditChainError(
      "audit_chain_row_cap_exceeded",
      `Audit chain exceeds the maximum of ${maxRows} rows.`,
      { maxRows, rowCount: entries.length },
    );
  }

  const result = verifyHashChain(entries);

  const sorted = [...entries].sort((a, b) =>
    String(a.timestamp).localeCompare(String(b.timestamp)),
  );
  // head hash = last hashed entry's hash, or genesis if none
  let headHash = GENESIS_HASH;
  for (const e of sorted) {
    if (e.entryHash) headHash = e.entryHash;
  }

  const boundaries: ChainBoundaries = options.boundaries ?? {
    genesisHash: GENESIS_HASH,
    headHash,
    count: entries.length,
  };

  return { result, boundaries };
}
