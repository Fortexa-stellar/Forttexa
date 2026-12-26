import { beforeEach, describe, expect, it } from "vitest";

import {
  getStorageMetricsSnapshot,
  measureStorageOperation,
  resetStorageMetrics,
} from "@/lib/observability/storage-metrics";

describe("storage operation metrics", () => {
  beforeEach(() => resetStorageMetrics());

  it("returns bounded zero samples for every known store and operation", () => {
    const snapshot = getStorageMetricsSnapshot();

    expect(snapshot.stores.map(({ store }) => store)).toEqual(["audit", "policy"]);
    for (const { operations } of snapshot.stores) {
      for (const operation of Object.values(operations)) {
        expect(operation.sampleCount).toBe(0);
        expect(operation.failureCount).toBe(0);
        expect(operation.minDurationMs).toBeNull();
        expect(operation.maxDurationMs).toBeNull();
        expect(operation.latencyBuckets).toHaveLength(8);
      }
    }
  });

  it("uses the injected monotonic clock and places durations in fixed buckets", async () => {
    const times = [10, 11, 20, 21.01, 30, 1030, 1031, 2032];
    const now = () => times.shift()!;

    await measureStorageOperation("audit", "read", async () => "ok", now);
    await measureStorageOperation("audit", "read", async () => "ok", now);
    await measureStorageOperation("audit", "read", async () => "ok", now);
    await measureStorageOperation("audit", "read", async () => "ok", now);

    const read = getStorageMetricsSnapshot().stores[0]!.operations.read;
    expect(read.sampleCount).toBe(4);
    expect(read.failureCount).toBe(0);
    expect(read.minDurationMs).toBe(1);
    expect(read.maxDurationMs).toBe(1001);
    expect(read.latencyBuckets.map(({ count }) => count)).toEqual([1, 1, 0, 0, 0, 0, 1, 1]);
  });

  it("counts failed writes and rethrows the original error", async () => {
    const error = new Error("storage write failed");
    const times = [100, 107];

    await expect(
      measureStorageOperation("policy", "write", async () => {
        throw error;
      }, () => times.shift()!),
    ).rejects.toBe(error);

    const write = getStorageMetricsSnapshot().stores[1]!.operations.write;
    expect(write.sampleCount).toBe(1);
    expect(write.failureCount).toBe(1);
    expect(write.latencyBuckets[2]?.count).toBe(1);
  });
});
