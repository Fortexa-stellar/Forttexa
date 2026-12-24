import { beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";

import { AUTH_COOKIE_KEY, createSessionToken } from "@/lib/auth/session";
import { GET } from "@/app/api/audit/route";
import { GET as exportGET } from "@/app/api/audit/export/route";
import { appendAuditEntry, resetAuditState } from "@/lib/storage/audit-store";
import type { AuditEntry, DecisionType } from "@/lib/types/domain";

function operatorCookie() {
  process.env.FORTEXA_AUTH_SECRET = "integration-test-secret";
  const token = createSessionToken({
    email: "operator@fortexa.local",
    role: "operator",
    userId: "audit-operator-id",
    expiresInSeconds: 120,
  });

  return `${AUTH_COOKIE_KEY}=${token}`;
}

function viewerCookie() {
  process.env.FORTEXA_AUTH_SECRET = "integration-test-secret";
  const token = createSessionToken({
    email: "viewer@fortexa.local",
    role: "viewer",
    userId: "audit-viewer-id",
    expiresInSeconds: 120,
  });

  return `${AUTH_COOKIE_KEY}=${token}`;
}

describe("/api/audit route authorization", () => {
  it("returns 401 when unauthenticated", async () => {
    const request = new NextRequest("http://localhost/api/audit", { method: "GET" });
    const response = await GET(request);

    expect(response.status).toBe(401);
  });

  it("returns 200 for operator", async () => {
    const request = new NextRequest("http://localhost/api/audit", {
      method: "GET",
      headers: { cookie: operatorCookie() },
    });
    const response = await GET(request);

    expect(response.status).toBe(200);

    const payload = (await response.json()) as { entries: unknown[]; userId: string };
    expect(Array.isArray(payload.entries)).toBe(true);
    expect(payload.userId).toBe("audit-operator-id");
  });

  it("returns 200 for viewer (read-only access allowed)", async () => {
    const request = new NextRequest("http://localhost/api/audit", {
      method: "GET",
      headers: { cookie: viewerCookie() },
    });
    const response = await GET(request);

    expect(response.status).toBe(200);

    const payload = (await response.json()) as { entries: unknown[]; userId: string };
    expect(Array.isArray(payload.entries)).toBe(true);
    expect(payload.userId).toBe("audit-viewer-id");
  });

  it("rejects unsafe pagination values with a stable validation code", async () => {
    const request = new NextRequest("http://localhost/api/audit?cursor=9007199254740992", {
      headers: { cookie: operatorCookie() },
    });
    const response = await GET(request);
    const payload = (await response.json()) as { code: string };

    expect(response.status).toBe(400);
    expect(payload.code).toBe("invalid_pagination_parameters");
  });

  it("returns at most the requested page size and its next cursor", async () => {
    const request = new NextRequest("http://localhost/api/audit?limit=1&cursor=0", {
      headers: { cookie: operatorCookie() },
    });
    const response = await GET(request);
    const payload = (await response.json()) as {
      entries: unknown[];
      pagination: { limit: number; offset: number; nextCursor: string | null };
    };

    expect(response.status).toBe(200);
    expect(payload.entries.length).toBeLessThanOrEqual(1);
    expect(payload.pagination).toMatchObject({ limit: 1, offset: 0 });
    expect(payload.pagination.nextCursor === null || payload.pagination.nextCursor === "1").toBe(true);
  });
});

const USER_A = "filter-user-a";
const USER_B = "filter-user-b";

function cookieFor(userId: string, role: "operator" | "viewer" = "viewer") {
  process.env.FORTEXA_AUTH_SECRET = "integration-test-secret";
  const token = createSessionToken({
    email: `${userId}@fortexa.local`,
    role,
    userId,
    expiresInSeconds: 120,
  });
  return `${AUTH_COOKIE_KEY}=${token}`;
}

function seededEntry(id: string, timestamp: string, decision: DecisionType): AuditEntry {
  return {
    id,
    timestamp,
    action: {
      id: `action-${id}`,
      name: `Payout ${id}`,
      kind: "api_payment",
      target: "api.example.com",
      domain: "api.example.com",
      amountXLM: 1,
    },
    decision,
    explanation: `Explanation ${id}`,
    triggeredPolicies: [],
    riskFindings: [],
  };
}

type AuditPagePayload = {
  entries: Array<{ id: string }>;
  userId: string;
  pagination: { limit: number; offset: number; nextCursor: string | null };
};

describe("/api/audit filtered pagination", () => {
  beforeAll(async () => {
    await resetAuditState(USER_A);
    await resetAuditState(USER_B);

    const userAEntries = [
      seededEntry("a1", "2026-01-01T10:00:00.000Z", "APPROVE"),
      seededEntry("a2", "2026-01-02T10:00:00.000Z", "BLOCK"),
      seededEntry("a3", "2026-01-03T10:00:00.000Z", "APPROVE"),
      seededEntry("a4", "2026-01-04T10:00:00.000Z", "APPROVE"),
      seededEntry("a5", "2026-01-05T10:00:00.000Z", "BLOCK"),
    ];
    for (const entry of userAEntries) {
      await appendAuditEntry(USER_A, entry);
    }

    const userBEntries = [
      seededEntry("b1", "2026-01-03T10:00:00.000Z", "APPROVE"),
      seededEntry("b2", "2026-01-04T10:00:00.000Z", "APPROVE"),
    ];
    for (const entry of userBEntries) {
      await appendAuditEntry(USER_B, entry);
    }
  });

  it.each([
    ["from", "from=not-a-date", "from"],
    ["to", "to=not-a-date", "to"],
    ["decision", "decision=INVALID_DECISION", "decision"],
  ])("rejects an invalid %s filter with a 400", async (_label, query, field) => {
    const response = await GET(
      new NextRequest(`http://localhost/api/audit?${query}`, {
        headers: { cookie: cookieFor(USER_A) },
      }),
    );
    const payload = (await response.json()) as { error: string; code: string };

    expect(response.status).toBe(400);
    expect(payload.code).toBe("invalid_audit_filter");
    expect(payload.error).toContain(field);
  });

  it("applies the filter before pagination and pages with nextCursor", async () => {
    const query =
      "from=2026-01-02T00:00:00.000Z&to=2026-01-05T00:00:00.000Z&decision=APPROVE&limit=1";
    const firstResponse = await GET(
      new NextRequest(`http://localhost/api/audit?${query}`, {
        headers: { cookie: cookieFor(USER_A) },
      }),
    );
    const first = (await firstResponse.json()) as AuditPagePayload;

    expect(firstResponse.status).toBe(200);
    expect(first.entries.map((entry) => entry.id)).toEqual(["a4"]);
    expect(first.pagination).toMatchObject({ limit: 1, offset: 0, nextCursor: "1" });

    const secondResponse = await GET(
      new NextRequest(`http://localhost/api/audit?${query}&cursor=${first.pagination.nextCursor}`, {
        headers: { cookie: cookieFor(USER_A) },
      }),
    );
    const second = (await secondResponse.json()) as AuditPagePayload;

    expect(secondResponse.status).toBe(200);
    expect(second.entries.map((entry) => entry.id)).toEqual(["a3"]);
    expect(second.pagination).toMatchObject({ limit: 1, offset: 1, nextCursor: null });
  });

  it("keeps each user's filtered pages scoped to the signed-in user", async () => {
    const query =
      "from=2026-01-01T00:00:00.000Z&to=2026-01-05T23:59:59.999Z&decision=APPROVE&limit=2";

    const aResponse = await GET(
      new NextRequest(`http://localhost/api/audit?${query}`, {
        headers: { cookie: cookieFor(USER_A) },
      }),
    );
    const aPayload = (await aResponse.json()) as AuditPagePayload;
    expect(aPayload.userId).toBe(USER_A);
    expect(aPayload.entries.map((entry) => entry.id)).toEqual(["a4", "a3"]);
    expect(aPayload.entries.some((entry) => entry.id.startsWith("b"))).toBe(false);
    expect(aPayload.pagination.nextCursor).toBe("2");

    const bResponse = await GET(
      new NextRequest(`http://localhost/api/audit?${query}`, {
        headers: { cookie: cookieFor(USER_B) },
      }),
    );
    const bPayload = (await bResponse.json()) as AuditPagePayload;
    expect(bPayload.userId).toBe(USER_B);
    expect(bPayload.entries.map((entry) => entry.id)).toEqual(["b2", "b1"]);
    expect(bPayload.entries.some((entry) => entry.id.startsWith("a"))).toBe(false);
    expect(bPayload.pagination.nextCursor).toBeNull();
  });

  it("agrees with the scope=mine export for the same bounds and decision", async () => {
    const query =
      "from=2026-01-03T00:00:00.000Z&to=2026-01-05T23:59:59.999Z&decision=APPROVE";
    const timelineResponse = await GET(
      new NextRequest(`http://localhost/api/audit?${query}&limit=50`, {
        headers: { cookie: cookieFor(USER_A) },
      }),
    );
    const timeline = (await timelineResponse.json()) as AuditPagePayload;

    const exportResponse = await exportGET(
      new NextRequest(`http://localhost/api/audit/export?format=json&scope=mine&${query}`, {
        headers: { cookie: cookieFor(USER_A) },
      }),
    );
    const exported = (await exportResponse.json()) as {
      scope: string;
      entries: Array<{ id: string }>;
    };

    expect(timelineResponse.status).toBe(200);
    expect(exportResponse.status).toBe(200);
    expect(exported.scope).toBe("mine");
    expect(timeline.entries.map((entry) => entry.id).sort()).toEqual(
      exported.entries.map((entry) => entry.id).sort(),
    );
    expect(exported.entries.map((entry) => entry.id).sort()).toEqual(["a3", "a4"]);
  });
});
