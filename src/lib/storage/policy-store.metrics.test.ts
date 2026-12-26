import { promises as fs } from "node:fs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { runWithDatabaseMock, storeDir } = vi.hoisted(() => {
  const root = process.env.TMPDIR ?? process.env.TEMP ?? "/tmp";
  const dir = `${root}/fortexa-policy-store-metrics-${Date.now()}`;
  process.env.FORTEXA_STORE_DIR = dir;
  delete process.env.DATABASE_URL;
  return {
    storeDir: dir,
    runWithDatabaseMock: vi.fn(async () => ({ available: false as const })),
  };
});

vi.mock("@/lib/storage/db", () => ({
  runWithDatabase: runWithDatabaseMock,
}));

import {
  getPolicyConfig,
  updatePolicyConfig,
} from "@/lib/storage/policy-store";
import {
  getStorageMetricsSnapshot,
  resetStorageMetrics,
} from "@/lib/observability/storage-metrics";

describe("policy store storage metrics", () => {
  beforeEach(async () => {
    resetStorageMetrics();
    runWithDatabaseMock.mockReset().mockResolvedValue({ available: false });
    await fs.rm(storeDir, { recursive: true, force: true });
  });

  afterAll(async () => {
    await fs.rm(storeDir, { recursive: true, force: true });
  });

  it("measures policy reads and writes through the file-backed store", async () => {
    const { policy } = await getPolicyConfig();
    await updatePolicyConfig(policy, "policy-store-metrics-test");

    const policyMetrics = getStorageMetricsSnapshot().stores[1]!;
    expect(policyMetrics.operations.read.sampleCount).toBeGreaterThan(0);
    expect(policyMetrics.operations.write.sampleCount).toBe(1);
    expect(policyMetrics.operations.read.failureCount).toBe(0);
    expect(policyMetrics.operations.write.failureCount).toBe(0);
  });
});
