import { z } from "zod";

/**
 * Stellar memo limits. A text memo is limited to 28 bytes of UTF-8, not 28
 * characters. A string of 15 two-byte characters is 15 long and 30 bytes, so a
 * character count lets it through and the SDK then refuses it while the
 * transaction is being built. Count the encoded bytes up front instead.
 *
 * Fortexa builds text memos by default. The typed editor also accepts the
 * other Stellar memo types:
 *   - `id`: a decimal uint64 string (up to 20 digits, at most 2^64 - 1)
 *   - `hash`: a 32-byte hash written as 64 hex characters
 *   - `return`: a 32-byte hash written as 64 hex characters
 */
export const MEMO_MAX_BYTES = {
  text: 28,
  id: 20,
  hash: 32,
  return: 32,
} as const;

export type MemoType = keyof typeof MEMO_MAX_BYTES;

export const MEMO_TYPES: readonly MemoType[] = ["text", "id", "hash", "return"] as const;

/** Length of a hash/return memo when written as hex characters. */
export const MEMO_HASH_HEX_LENGTH = 64;

const UINT64_MAX = (1n << 64n) - 1n;

/** Stable machine-readable code returned for an oversized text memo. */
export const MEMO_TOO_LONG_CODE = "memo_too_long";
/** Stable machine-readable code returned for a malformed id memo. */
export const MEMO_INVALID_ID_CODE = "memo_invalid_id";
/** Stable machine-readable code returned for a malformed hash/return memo. */
export const MEMO_INVALID_HASH_CODE = "memo_invalid_hash";

const encoder = new TextEncoder();

export function memoByteLength(memo: string): number {
  return encoder.encode(memo).length;
}

export function isMemoWithinByteLimit(memo: string, type: MemoType = "text"): boolean {
  return memoByteLength(memo) <= MEMO_MAX_BYTES[type];
}

export class MemoTooLongError extends Error {
  readonly code = MEMO_TOO_LONG_CODE;
  readonly maxBytes: number;
  readonly byteLength: number;

  // The memo text itself is free-form user content and is never put in the
  // message or the fields, so it cannot reach a log through this error.
  constructor(byteLength: number, maxBytes: number) {
    super(`Memo is ${byteLength} bytes; the limit is ${maxBytes} bytes.`);
    this.name = "MemoTooLongError";
    this.byteLength = byteLength;
    this.maxBytes = maxBytes;
  }
}

/** Throws {@link MemoTooLongError} when the memo exceeds the byte limit for its type. */
export function assertMemoWithinByteLimit(memo: string, type: MemoType = "text"): void {
  const byteLength = memoByteLength(memo);
  if (byteLength > MEMO_MAX_BYTES[type]) {
    throw new MemoTooLongError(byteLength, MEMO_MAX_BYTES[type]);
  }
}

/**
 * Zod rule for a text memo. The issue message is the stable code, so every
 * route that validates with it reports the same value in its field errors.
 */
export function withMemoByteLimit<T extends z.ZodString>(schema: T) {
  return schema.refine((memo) => isMemoWithinByteLimit(memo), { message: MEMO_TOO_LONG_CODE });
}

export type MemoValidationResult =
  | {
      ok: true;
      type: MemoType;
      /** Canonical value to submit, review and compare byte-for-byte. */
      value: string;
      byteLength: number;
    }
  | {
      ok: false;
      type: MemoType;
      /** Stable machine-readable code. Never contains the memo value. */
      code: string;
      /** Short message safe to show in the UI. Never contains the memo value. */
      message: string;
    };

/**
 * Canonicalize a raw memo value for its type. The canonical value is what the
 * review step shows and what is sent to the build/submit routes, so a review
 * can only approve the exact bytes that are submitted.
 *
 * The raw memo is never included in an error message or code.
 */
export function validateMemo(type: MemoType, raw: string): MemoValidationResult {
  const input = typeof raw === "string" ? raw : "";

  if (type === "text") {
    const byteLength = memoByteLength(input);
    if (byteLength > MEMO_MAX_BYTES.text) {
      return {
        ok: false,
        type,
        code: MEMO_TOO_LONG_CODE,
        message: `Memo is ${byteLength} bytes; the limit is ${MEMO_MAX_BYTES.text} bytes.`,
      };
    }
    return { ok: true, type, value: input, byteLength };
  }

  if (type === "id") {
    const value = input.trim();
    if (!/^\d{1,20}$/.test(value) || BigInt(value) > UINT64_MAX) {
      return {
        ok: false,
        type,
        code: MEMO_INVALID_ID_CODE,
        message: "Memo id must be a decimal uint64 value (0 to 18446744073709551615).",
      };
    }
    const canonical = BigInt(value).toString();
    return { ok: true, type, value: canonical, byteLength: canonical.length };
  }

  const value = input.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(value)) {
    return {
      ok: false,
      type,
      code: MEMO_INVALID_HASH_CODE,
      message: "Memo hash must be exactly 64 hexadecimal characters (32 bytes).",
    };
  }
  return { ok: true, type, value, byteLength: MEMO_MAX_BYTES[type] };
}

/** True when the type name is one of the supported Stellar memo types. */
export function isMemoType(value: unknown): value is MemoType {
  return typeof value === "string" && (MEMO_TYPES as readonly string[]).includes(value);
}

/** Maximum byte count for the "used / limit" counter in the editor. */
export function memoByteLimit(type: MemoType): number {
  return MEMO_MAX_BYTES[type];
}
