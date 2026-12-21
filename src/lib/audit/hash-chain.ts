import { createHash } from "node:crypto";

import type { AuditEntry } from "@/lib/types/domain";

export const GENESIS_HASH = "0".repeat(64);
export const DEFAULT_MAX_CHAIN_ROWS = 10_000;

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

/**
 * Deterministic SHA-256 over the entry fields and the previous link.
 * Keys are sorted so the same entry hashes the same way from any store.
 */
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

export interface ChainBoundaries {
  firstEntryHash: string | null;
  lastEntryHash: string | null;
  count: number;
}

export type ChainVerificationResult =
  | {
      valid: true;
      checkedCount: number;
      legacyCount: number;
    }
  | {
      valid: false;
      reason: string;
      entryId?: string;
      index?: number;
      checkedCount: number;
      legacyCount: number;
    };

export interface VerifiedChain {
  result: ChainVerificationResult;
  boundaries: ChainBoundaries;
}

export class AuditChainError extends Error {
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "AuditChainError";
    this.code = code;
    this.details = details;
  }
}

function hasChainFields(entry: AuditEntry): entry is AuditEntry & {
  entryHash: string;
  previousHash: string;
} {
  return typeof entry.entryHash === "string" && typeof entry.previousHash === "string";
}

/**
 * Verifies the hash chain of audit entries. Entries are ordered by timestamp
 * internally; legacy entries without hash fields are skipped and counted.
 */
export function verifyHashChain(
  entries: AuditEntry[],
  boundary?: Partial<ChainBoundaries> | null,
): ChainVerificationResult {
  const ordered = [...entries].sort((left, right) =>
    left.timestamp < right.timestamp ? -1 : left.timestamp > right.timestamp ? 1 : 0,
  );

  let checkedCount = 0;
  let legacyCount = 0;
  let previousEntryHash: string | null = null;
  let firstEntryHash: string | null = null;
  let lastEntryHash: string | null = null;

  for (let index = 0; index < ordered.length; index++) {
    const entry = ordered[index]!;
    if (!hasChainFields(entry)) {
      legacyCount += 1;
      continue;
    }

    const expectedPrevious = previousEntryHash ?? GENESIS_HASH;
    if (entry.previousHash !== expectedPrevious) {
      return {
        valid: false,
        reason: `previousHash mismatch at ${entry.id}: expected ${expectedPrevious}, got ${entry.previousHash}`,
        entryId: entry.id,
        index,
        checkedCount,
        legacyCount,
      };
    }

    const recomputed = computeEntryHash({
      ...entry,
      previousHash: entry.previousHash,
    });
    if (recomputed !== entry.entryHash) {
      return {
        valid: false,
        reason: `entryHash mismatch at ${entry.id}`,
        entryId: entry.id,
        index,
        checkedCount,
        legacyCount,
      };
    }

    checkedCount += 1;
    firstEntryHash ??= entry.entryHash;
    lastEntryHash = entry.entryHash;
    previousEntryHash = entry.entryHash;
  }

  if (checkedCount > 0 && boundary) {
    if (
      boundary.firstEntryHash !== undefined &&
      boundary.firstEntryHash !== null &&
      boundary.firstEntryHash !== firstEntryHash
    ) {
      return {
        valid: false,
        reason: "boundary mismatch: first entry hash does not match",
        entryId: ordered[0]?.id,
        index: 0,
        checkedCount,
        legacyCount,
      };
    }
    if (
      boundary.lastEntryHash !== undefined &&
      boundary.lastEntryHash !== null &&
      boundary.lastEntryHash !== lastEntryHash
    ) {
      return {
        valid: false,
        reason: "boundary mismatch: last entry hash does not match",
        entryId: ordered.at(-1)?.id,
        index: ordered.length - 1,
        checkedCount,
        legacyCount,
      };
    }
  }

  return { valid: true, checkedCount, legacyCount };
}

/**
 * Shared verifier used by the audit export and integrity routes. It enforces
 * the row cap, verifies the chain and echoes the verified boundaries.
 */
export function verifyAuditChain(
  entries: AuditEntry[],
  options: { boundaries?: Partial<ChainBoundaries>; maxRows?: number } = {},
): VerifiedChain {
  const maxRows = options.maxRows ?? DEFAULT_MAX_CHAIN_ROWS;
  if (entries.length > maxRows) {
    throw new AuditChainError(
      "audit_chain_row_cap_exceeded",
      `Audit chain exceeds the maximum of ${maxRows} rows.`,
      { maxRows, rowCount: entries.length },
    );
  }

  const ordered = [...entries].sort((left, right) =>
    left.timestamp < right.timestamp ? -1 : left.timestamp > right.timestamp ? 1 : 0,
  );
  const hashed = ordered.filter(hasChainFields);
  const result = verifyHashChain(ordered, options.boundaries);

  return {
    result,
    boundaries: {
      firstEntryHash: hashed[0]?.entryHash ?? null,
      lastEntryHash: hashed.at(-1)?.entryHash ?? null,
      count: hashed.length,
    },
  };
}
