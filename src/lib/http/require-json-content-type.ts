import type { NextRequest } from "next/server";

export type RequireJsonContentTypeResult =
  | { ok: true }
  | { ok: false; error: string };

export function requireJsonContentType(request: NextRequest): RequireJsonContentTypeResult {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    return {
      ok: false,
      error: "Unsupported media type. Expected application/json.",
    };
  }
  return { ok: true };
}
