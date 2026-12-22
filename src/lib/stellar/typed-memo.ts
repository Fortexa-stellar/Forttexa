import { Memo } from "@stellar/stellar-sdk";

import {
  MEMO_MAX_BYTES,
  MEMO_TOO_LONG_CODE,
  MemoTooLongError,
  memoByteLength,
  validateMemo,
  type MemoType,
} from "./memo";

export function buildStellarMemo(type: MemoType, value: string) {
  const result = validateMemo(type, value);
  if (!result.ok) {
    if (result.code === MEMO_TOO_LONG_CODE) {
      throw new MemoTooLongError(memoByteLength(value), MEMO_MAX_BYTES.text);
    }
    throw new Error(result.code);
  }
  switch (type) {
    case "text":
      return Memo.text(result.value);
    case "id":
      return Memo.id(result.value);
    case "hash":
      return Memo.hash(result.value);
    case "return":
      return Memo.return(result.value);
  }
}

export function readStellarMemo(memo: Memo): { memoType: MemoType; memo: string } | null {
  const value = memo.value;
  if (memo.type === "text") {
    return {
      memoType: "text",
      memo: Buffer.isBuffer(value) ? value.toString("utf8") : String(value ?? ""),
    };
  }
  if (memo.type === "id") return { memoType: "id", memo: String(value) };
  if ((memo.type === "hash" || memo.type === "return") && Buffer.isBuffer(value)) {
    return { memoType: memo.type, memo: value.toString("hex") };
  }
  return null;
}
