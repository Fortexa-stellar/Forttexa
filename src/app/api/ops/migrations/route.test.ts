import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const readRecorded = vi.fn();
vi.mock("@/lib/storage/db", () => ({
  readRecordedMigrationRevisions: (...args: unknown[]) => readRecorded(...args),
}));

import { AUTH_COOKIE_KEY, createSessionToken } from "@/lib/auth/session";
import { STORAGE_MIGRATIONS } from "@/lib/storage/migrations";
import { GET } from "./route";

function cookieFor(role: "operator" | "viewer") {
  process.env.FORTEXA_AUTH_SECRET = "ops-migrations-test-secret";
  const token = createSessionToken({
    email: `${role}@fortexa.local`,
    role,
    userId: `${role}-id`,
    expiresInSeconds: 120,
  });
  return `${AUTH_COOKIE_KEY}=${token}`;
}

describe("/api/ops/migrations route", () => {
  beforeEach(() => {
    readRecorded.mockReset();
    readRecorded.mockResolvedValue({
      configured: true,
      ok: true,
      revisions: STORAGE_MIGRATIONS.map((migration) => migration.id),
    });
  });

  afterEach(() => {
    delete process.env.FORTEXA_AUTH_SECRET;
  });

  it("returns 401 when unauthenticated", async () => {
    const response = await GET(new NextRequest("http://localhost/api/ops/migrations"));
    expect(response.status).toBe(401);
    expect(readRecorded).not.toHaveBeenCalled();
  });

  it("returns 403 for a viewer (admin-only summary)", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/ops/migrations", {
        headers: { cookie: cookieFor("viewer") },
      }),
    );
    expect(response.status).toBe(403);
    expect(readRecorded).not.toHaveBeenCalled();
  });

  it("returns the bounded diagnostics for an operator", async () => {
    readRecorded.mockResolvedValue({
      configured: true,
      ok: true,
      revisions: [STORAGE_MIGRATIONS[0]!.id, "999_future", null],
    });
    const response = await GET(
      new NextRequest("http://localhost/api/ops/migrations", {
        headers: { cookie: cookieFor("operator") },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");

    const body = (await response.json()) as {
      ok: boolean;
      report: {
        summary: { applied: number; pending: number; unexpected: number; unreadable: number };
        unexpected: string[];
        unreadable: string[];
        diagnostics: string[];
      };
    };

    expect(body.ok).toBe(true);
    expect(body.report.summary).toEqual({
      applied: 1,
      pending: STORAGE_MIGRATIONS.length - 1,
      unexpected: 1,
      unreadable: 1,
    });
    expect(body.report.unexpected).toEqual(["999_future"]);
    expect(body.report.unreadable).toEqual(["row 3 (unreadable revision value)"]);
    expect(JSON.stringify(body)).not.toMatch(/CREATE TABLE|ALTER TABLE|SELECT|postgres(ql)?:\/\//i);
  });

  it("reports a read failure without crashing", async () => {
    readRecorded.mockResolvedValue({ configured: true, ok: false });
    const response = await GET(
      new NextRequest("http://localhost/api/ops/migrations", {
        headers: { cookie: cookieFor("operator") },
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { report: { readFailed: boolean; ready: boolean } };
    expect(body.report.readFailed).toBe(true);
    expect(body.report.ready).toBe(false);
  });
});
