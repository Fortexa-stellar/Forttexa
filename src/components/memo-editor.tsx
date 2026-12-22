"use client";

import type { RefObject } from "react";

import { Input } from "@/components/ui/input";
import {
  MEMO_HASH_HEX_LENGTH,
  MEMO_TYPES,
  memoByteLength,
  memoByteLimit,
  validateMemo,
  type MemoType,
} from "@/lib/stellar/memo";

export type MemoEditorProps = {
  type: MemoType;
  /** Raw user input. Never written to storage or logs by this component. */
  value: string;
  onTypeChange: (type: MemoType) => void;
  onValueChange: (value: string) => void;
  /** Error returned by the server for the memo field, if any. */
  serverError?: string | null;
  disabled?: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  id?: string;
};

const TYPE_HINT: Record<MemoType, string> = {
  text: "Text memo: up to 28 UTF-8 bytes (accents and emoji use more than one byte).",
  id: "Id memo: decimal uint64 value, up to 20 digits.",
  hash: `Hash memo: exactly ${MEMO_HASH_HEX_LENGTH} hexadecimal characters (32 bytes).`,
  return: `Return memo: exactly ${MEMO_HASH_HEX_LENGTH} hexadecimal characters (32 bytes).`,
};

const TYPE_LABEL: Record<MemoType, string> = {
  text: "Text",
  id: "Id",
  hash: "Hash",
  return: "Return",
};

/**
 * Reusable typed memo editor with live UTF-8 byte accounting and per-type
 * validation. The parent owns the value; this component only renders and
 * reports changes. It never logs or persists the memo content.
 */
export function MemoEditor({
  type,
  value,
  onTypeChange,
  onValueChange,
  serverError = null,
  disabled = false,
  inputRef,
  id = "stellar-memo",
}: MemoEditorProps) {
  const validation = validateMemo(type, value);
  const byteLength = type === "text" ? memoByteLength(value) : validation.ok ? validation.byteLength : 0;
  const limit = memoByteLimit(type);
  const clientError = validation.ok ? null : validation.message;
  const errors = [clientError, serverError].filter(
    (message): message is string => typeof message === "string" && message.length > 0,
  );
  const invalid = errors.length > 0;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={id}
          className="text-xs font-medium uppercase tracking-wider text-[hsl(var(--muted-foreground))]"
        >
          Stellar memo
        </label>
        <div className="flex items-center gap-2">
          <select
            aria-label="Memo type"
            data-testid="memo-type"
            className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.4)] px-2 py-1 text-xs"
            value={type}
            disabled={disabled}
            onChange={(event) => onTypeChange(event.target.value as MemoType)}
          >
            {MEMO_TYPES.map((option) => (
              <option key={option} value={option}>
                {TYPE_LABEL[option]}
              </option>
            ))}
          </select>
          <span
            data-testid="memo-byte-count"
            className={invalid ? "text-xs text-rose-400" : "text-xs text-[hsl(var(--muted-foreground))]"}
          >
            {byteLength} / {limit} bytes
          </span>
        </div>
      </div>
      <Input
        id={id}
        ref={inputRef}
        data-testid="memo-input"
        type="text"
        value={value}
        disabled={disabled}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : `${id}-hint`}
        onChange={(event) => onValueChange(event.target.value)}
        placeholder={type === "text" ? "fortexa:payment-id" : type === "id" ? "0" : "64 hex characters"}
      />
      <p id={`${id}-hint`} className="text-xs text-[hsl(var(--muted-foreground))]">
        {TYPE_HINT[type]}
      </p>
      {errors.map((message) => (
        <p key={message} id={`${id}-error`} role="alert" className="text-xs text-rose-400">
          {message}
        </p>
      ))}
    </div>
  );
}
