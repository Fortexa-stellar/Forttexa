import { performance } from "node:perf_hooks";

export const STORAGE_METRIC_STORES = ["audit", "policy"] as const;
export const STORAGE_METRIC_OPERATIONS = ["read", "write"] as const;

export type StorageMetricStore = (typeof STORAGE_METRIC_STORES)[number];
export type StorageMetricOperation = (typeof STORAGE_METRIC_OPERATIONS)[number];

const LATENCY_BUCKET_LIMITS_MS = [1, 5, 10, 50, 100, 500, 1000] as const;
const LATENCY_BUCKET_LABELS = [
  "0-1 ms",
  "1-5 ms",
  "5-10 ms",
  "10-50 ms",
  "50-100 ms",
  "100-500 ms",
  "500-1000 ms",
  ">1000 ms",
] as const;

type OperationMetrics = {
  sampleCount: number;
  failureCount: number;
  minDurationMs: number | null;
  maxDurationMs: number | null;
  latencyBuckets: number[];
};

type StoreMetrics = Record<StorageMetricOperation, OperationMetrics>;

const metrics = new Map<StorageMetricStore, StoreMetrics>();

function emptyOperationMetrics(): OperationMetrics {
  return {
    sampleCount: 0,
    failureCount: 0,
    minDurationMs: null,
    maxDurationMs: null,
    latencyBuckets: LATENCY_BUCKET_LABELS.map(() => 0),
  };
}

function getOperationMetrics(
  store: StorageMetricStore,
  operation: StorageMetricOperation,
): OperationMetrics {
  let storeMetrics = metrics.get(store);
  if (!storeMetrics) {
    storeMetrics = {
      read: emptyOperationMetrics(),
      write: emptyOperationMetrics(),
    };
    metrics.set(store, storeMetrics);
  }
  return storeMetrics[operation];
}

function recordOperation(
  store: StorageMetricStore,
  operation: StorageMetricOperation,
  durationMs: number,
  failed: boolean,
) {
  const aggregate = getOperationMetrics(store, operation);
  const duration = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
  const bucketIndex = LATENCY_BUCKET_LIMITS_MS.findIndex((limit) => duration <= limit);
  const index = bucketIndex < 0 ? LATENCY_BUCKET_LABELS.length - 1 : bucketIndex;

  aggregate.sampleCount += 1;
  aggregate.failureCount += failed ? 1 : 0;
  aggregate.minDurationMs =
    aggregate.minDurationMs === null ? duration : Math.min(aggregate.minDurationMs, duration);
  aggregate.maxDurationMs =
    aggregate.maxDurationMs === null ? duration : Math.max(aggregate.maxDurationMs, duration);
  aggregate.latencyBuckets[index] = (aggregate.latencyBuckets[index] ?? 0) + 1;
}

export async function measureStorageOperation<T>(
  store: StorageMetricStore,
  operation: StorageMetricOperation,
  action: () => Promise<T>,
  now: () => number = () => performance.now(),
): Promise<T> {
  const startedAt = now();
  let failed = false;
  try {
    return await action();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    recordOperation(store, operation, now() - startedAt, failed);
  }
}

export function getStorageMetricsSnapshot() {
  return {
    stores: STORAGE_METRIC_STORES.map((store) => {
      const current = metrics.get(store);
      return {
        store,
        operations: Object.fromEntries(
          STORAGE_METRIC_OPERATIONS.map((operation) => {
            const aggregate = current?.[operation] ?? emptyOperationMetrics();
            return [
              operation,
              {
                sampleCount: aggregate.sampleCount,
                failureCount: aggregate.failureCount,
                minDurationMs: aggregate.minDurationMs,
                maxDurationMs: aggregate.maxDurationMs,
                latencyBuckets: LATENCY_BUCKET_LABELS.map((label, index) => ({
                  label,
                  count: aggregate.latencyBuckets[index] ?? 0,
                })),
              },
            ];
          }),
        ) as Record<
          StorageMetricOperation,
          {
            sampleCount: number;
            failureCount: number;
            minDurationMs: number | null;
            maxDurationMs: number | null;
            latencyBuckets: Array<{ label: string; count: number }>;
          }
        >,
      };
    }),
  };
}

export function resetStorageMetrics() {
  metrics.clear();
}

export const STORAGE_LATENCY_BUCKET_LIMITS_MS = LATENCY_BUCKET_LIMITS_MS;
