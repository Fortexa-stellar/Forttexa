import { promises as fs } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  const tempRoot = process.env.TMPDIR ?? process.env.TEMP ?? "/tmp";
  process.env.FORTEXA_STORE_DIR = `${tempRoot}/fortexa-audit-store-${Date.now()}`;
  delete process.env.DATABASE_URL;
});

const { runWithDatabaseMock } = vi.hoisted(() => ({
  runWithDatabaseMock: vi.fn<
    (
      name: string,
      action: (pool: never) => Promise<unknown>,
    ) => Promise<{ available: false } | { available: true; value: unknown }>
  >(async () => ({ available: false })),
}));

vi.mock("@/lib/storage/db", () => ({
  runWithDatabase: runWithDatabaseMock,
  runWithDatabaseStrict: runWithDatabaseMock,
}));

import { computeEntryHash, GENESIS_HASH, verifyHashChain } from "@/lib/audit/hash-chain";
import { appendAuditEntry, countAuditEntriesWithStellarTxHash, listAuditEntries, listAuditEntriesInWindow } from "@/lib/storage/audit-store";
import { parseAuditWindow, summarizeDecisions } from "@/lib/audit/decision-summary";
import type { AuditEntry } from "@/lib/types/domain";

const storePath = join(process.env.FORTEXA_STORE_DIR!, "audit.json");
const USER_ID = "audit-concurrency-user";

function makeEntry(id: string, timestamp = new Date().toISOString()): AuditEntry {
  return {
    id,
    timestamp,
    action: {
      id,
      name: "Audit fixture action",
      kind: "api_payment",
      target: "fixture:payment",
      domain: "fixture.example",
      amountXLM: 1,
    },
    decision: "APPROVE",
    explanation: "fixture",
    triggeredPolicies: [],
    riskFindings: [],
  };
}

describe("audit-store append serialization", () => {
  beforeEach(async () => {
    runWithDatabaseMock.mockReset().mockResolvedValue({ available: false });
    await fs.rm(process.env.FORTEXA_STORE_DIR!, { recursive: true, force: true });
  });

  afterAll(async () => {
    await fs.rm(process.env.FORTEXA_STORE_DIR!, { recursive: true, force: true });
  });

  it("keeps overlapping appends on one verified hash chain", async () => {
    const timestamp = new Date().toISOString();
    await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        appendAuditEntry(USER_ID, makeEntry(`entry-${index}`, timestamp)),
      ),
    );

    const entries = await listAuditEntries(USER_ID);
    const verification = verifyHashChain(
      [...entries]
        .sort((left, right) => left.timestamp.localeCompare(right.timestamp))
        .map((entry) => ({
        hash: entry.entryHash ?? "",
        previousHash: entry.previousHash ?? GENESIS_HASH,
        })),
    );

    expect(entries).toHaveLength(12);
    expect(verification).toBe(true);
    const ascending = [...entries].sort((left, right) => left.timestamp.localeCompare(right.timestamp));
    expect(ascending[0]?.previousHash).toBe(GENESIS_HASH);
    for (let index = 1; index < ascending.length; index++) {
      expect(ascending[index]?.previousHash).toBe(ascending[index - 1]?.entryHash);
    }
    expect(ascending.at(-1)?.entryHash).toBe(
      computeEntryHash({ ...ascending.at(-1)!, previousHash: ascending.at(-1)!.previousHash! }),
    );
  });

  it("returns the requested page from the file-backed store", async () => {
    await appendAuditEntry(USER_ID, makeEntry("oldest", "2026-01-01T00:00:00.000Z"));
    await appendAuditEntry(USER_ID, makeEntry("middle", "2026-01-02T00:00:00.000Z"));
    await appendAuditEntry(USER_ID, makeEntry("newest", "2026-01-03T00:00:00.000Z"));

    const page = await listAuditEntries(USER_ID, undefined, { limit: 1, offset: 1 });

    expect(page.map((entry) => entry.id)).toEqual(["middle"]);
  });

  it("reads only one user's bounded UTC window in file and database modes", async () => {
    const first = makeEntry("before", "2026-04-01T23:59:59.999Z");
    const second = makeEntry("inside", "2026-04-02T00:00:00.000Z");
    const other = makeEntry("other-user", "2026-04-02T12:00:00.000Z");
    await appendAuditEntry(USER_ID, first);
    await appendAuditEntry(USER_ID, second);
    await appendAuditEntry("different-user", other);
    const window = parseAuditWindow("2026-04-02", "2026-04-03")!;

    const fileRows = await listAuditEntriesInWindow(USER_ID, window);
    expect(fileRows.map((entry) => entry.id)).toEqual(["inside"]);
    expect(summarizeDecisions(fileRows, window).find((row) => row.day === "2026-04-03" && row.kind === "api_payment")?.counts.APPROVE).toBe(0);

    const query = vi.fn(async (_sql: string, values: unknown[]) => ({
      rows: values[0] === USER_ID ? [{ payload: second }] : [],
    }));
    runWithDatabaseMock.mockImplementationOnce(async (_name, action) => ({
      available: true as const,
      value: await action({ query } as never),
    }));
    const dbRows = await listAuditEntriesInWindow(USER_ID, window);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("WHERE user_id = $1 AND timestamp >= $2::timestamptz AND timestamp < $3::timestamptz"),
      [USER_ID, window.start, window.endExclusive],
    );
    expect(summarizeDecisions(dbRows, window)).toEqual(summarizeDecisions(fileRows, window));
  });

  it("counts submitted rows in the file store, including repeated transaction hashes", async () => {
    await fs.mkdir(process.env.FORTEXA_STORE_DIR!, { recursive: true });
    await fs.writeFile(
      storePath,
      JSON.stringify({
        auditByUser: {
          operator: [
            { ...makeEntry("submitted-1"), stellarTxHash: "unique-hash" },
            { ...makeEntry("pending"), stellarTxHash: "" },
            { ...makeEntry("submitted-2"), stellarTxHash: "same-hash" },
          ],
          viewer: [{ ...makeEntry("submitted-3"), stellarTxHash: "same-hash" }],
        },
        usageByUser: {},
      }),
      "utf8",
    );

    expect(await countAuditEntriesWithStellarTxHash()).toBe(3);
  });

  it("uses a database aggregate instead of selecting audit payloads", async () => {
    const query = vi.fn(async (sql: string) => ({
      rows: [{ count: sql.includes("COUNT(*)") ? "3" : "0" }],
    }));
    const pool = { query };
    runWithDatabaseMock.mockImplementationOnce(async (_name, action) => ({
      available: true as const,
      value: await action(pool as never),
    }));

    expect(await countAuditEntriesWithStellarTxHash()).toBe(3);
    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0]?.[0]).toContain("COUNT(*)");
    expect(query.mock.calls[0]?.[0]).toContain("payload ->> 'stellarTxHash'");
    expect(query.mock.calls[0]?.[0]).not.toContain("SELECT payload");
  });

  it("bounds database reads with SQL limit and offset", async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const pool = { query };
    runWithDatabaseMock.mockImplementationOnce(async (_name, action) => ({
      available: true as const,
      value: await action(pool as never),
    }));

    await listAuditEntries(USER_ID, undefined, { limit: 26, offset: 75 });

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("LIMIT $2 OFFSET $3"),
      [USER_ID, 26, 75],
    );
  });

  it("preserves the last committed file-store tip when atomic replacement fails", async () => {
    await appendAuditEntry(USER_ID, makeEntry("first"));
    const renameSpy = vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("disk write failed"));

    await expect(appendAuditEntry(USER_ID, makeEntry("second"))).rejects.toThrow("disk write failed");

    renameSpy.mockRestore();
    const entries = await listAuditEntries(USER_ID);
    expect(entries).toHaveLength(1);
    expect(
      verifyHashChain(
        entries.map((entry) => ({
          hash: entry.entryHash ?? "",
          previousHash: entry.previousHash ?? GENESIS_HASH,
        })),
      ),
    ).toBe(true);
  });

  it("rolls back a failed database insert and does not fall back to a file append", async () => {
    const calls: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        calls.push(sql);
        if (sql.includes("SELECT entry_hash")) return { rows: [] };
        if (sql.includes("next_sequence")) return { rows: [{ next_sequence: "1" }] };
        if (sql.includes("INSERT INTO fortexa_audit_entries")) throw new Error("insert failed");
        return { rows: [] };
      }),
      release: vi.fn(),
    };
    const pool = { connect: vi.fn(async () => client) };
    runWithDatabaseMock.mockImplementationOnce(async (_name, action) => {
      try {
        return { available: true as const, value: await action(pool as never) };
      } catch (error) {
        throw error;
      }
    });

    await expect(appendAuditEntry(USER_ID, makeEntry("db-failure"))).rejects.toThrow("insert failed");
    expect(calls).toContain("ROLLBACK");
    expect(calls).not.toContain("COMMIT");
    expect(await fs.access(storePath).then(() => true, () => false)).toBe(false);
  });
});
