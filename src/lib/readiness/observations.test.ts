import { describe, expect, it } from "vitest";

import {
  EMPTY_READINESS_OBSERVATION,
  READINESS_HISTORY_LIMIT,
  readinessSampleFromHealthBody,
  recordReadinessSample,
  unavailableReadinessSample,
  type CheckState,
  type ReadinessSample,
} from "@/lib/readiness/observations";

function sample(
  at: number,
  checks: { migration: CheckState; policy_store: CheckState; network: CheckState },
): ReadinessSample {
  return { at, available: true, checks };
}

const ALL_PASS = { migration: "pass", policy_store: "pass", network: "pass" } as const;

describe("readiness observations", () => {
  it("tracks newly failed and recovered checks across refreshes", () => {
    let observation = EMPTY_READINESS_OBSERVATION;
    observation = recordReadinessSample(observation, sample(1000, ALL_PASS));
    expect(observation.transitions).toEqual({ newlyFailed: [], recovered: [] });

    observation = recordReadinessSample(
      observation,
      sample(2000, { migration: "pass", policy_store: "fail", network: "fail" }),
    );
    expect(observation.transitions).toEqual({ newlyFailed: ["policy_store", "network"], recovered: [] });

    // Partial recovery: network recovers, policy store is still failed.
    observation = recordReadinessSample(
      observation,
      sample(3000, { migration: "pass", policy_store: "fail", network: "pass" }),
    );
    expect(observation.transitions).toEqual({ newlyFailed: [], recovered: ["network"] });
  });

  it("treats an unavailable response as unknown and resumes cleanly after reconnect", () => {
    let observation = EMPTY_READINESS_OBSERVATION;
    observation = recordReadinessSample(
      observation,
      sample(1000, { migration: "pass", policy_store: "fail", network: "pass" }),
    );
    expect(observation.transitions.newlyFailed).toEqual(["policy_store"]);

    // Unavailable fetch between valid samples changes nothing and reports no recovery.
    observation = recordReadinessSample(observation, unavailableReadinessSample(2000));
    expect(observation.transitions).toEqual({ newlyFailed: [], recovered: [] });
    expect(observation.history.at(-1)).toMatchObject({ available: false });
    expect(observation.lastKnown).toMatchObject({ policy_store: "fail" });

    // Reconnect: the failed check is recovered, and it is not repeated as newly failed.
    observation = recordReadinessSample(observation, sample(3000, ALL_PASS));
    expect(observation.transitions).toEqual({ newlyFailed: [], recovered: ["policy_store"] });
  });

  it("does not repeat a failure on consecutive failed samples", () => {
    let observation = EMPTY_READINESS_OBSERVATION;
    const failed = { migration: "fail", policy_store: "pass", network: "pass" } as const;
    observation = recordReadinessSample(observation, sample(1000, failed));
    expect(observation.transitions.newlyFailed).toEqual(["migration"]);

    observation = recordReadinessSample(observation, sample(2000, failed));
    expect(observation.transitions).toEqual({ newlyFailed: [], recovered: [] });
  });

  it("keeps a bounded in-memory history", () => {
    let observation = EMPTY_READINESS_OBSERVATION;
    for (let index = 0; index < READINESS_HISTORY_LIMIT + 5; index += 1) {
      observation = recordReadinessSample(observation, sample(index, ALL_PASS));
    }
    expect(observation.history).toHaveLength(READINESS_HISTORY_LIMIT);
    expect(observation.history[0]!.at).toBe(5);
    expect(observation.history.at(-1)!.at).toBe(READINESS_HISTORY_LIMIT + 4);
  });

  it("maps health bodies to samples and unknown when unreadable", () => {
    const fromChecks = readinessSampleFromHealthBody(
      { ready: false, checks: { migration: "pass", policy_store: "fail", network: "pass" } },
      42,
    );
    expect(fromChecks).toEqual({
      at: 42,
      available: true,
      checks: { migration: "pass", policy_store: "fail", network: "pass" },
    });

    expect(readinessSampleFromHealthBody({ ready: true, failingChecks: [] }, 7)).toMatchObject({
      available: true,
      checks: ALL_PASS,
    });

    const unreadable = readinessSampleFromHealthBody(null, 9);
    expect(unreadable.available).toBe(false);
    expect(unreadable.checks).toEqual({ migration: "unknown", policy_store: "unknown", network: "unknown" });
  });
});

describe("readiness observer with injectable clock", () => {
  it("stamps samples from the injected clock and resumes after an unavailable fetch", async () => {
    const { createReadinessObserver } = await import("@/lib/readiness/observations");
    let now = 1000;
    const observer = createReadinessObserver(() => now);

    observer.observeHealth({ ready: true, checks: { migration: "pass", policy_store: "pass", network: "pass" } });
    now = 2000;
    observer.observeHealth({ ready: false, checks: { migration: "pass", policy_store: "fail", network: "pass" } });
    expect(observer.snapshot().transitions.newlyFailed).toEqual(["policy_store"]);
    expect(observer.snapshot().history.at(-1)!.at).toBe(2000);

    now = 3000;
    observer.observeUnavailable();
    expect(observer.snapshot().transitions).toEqual({ newlyFailed: [], recovered: [] });
    expect(observer.snapshot().history.at(-1)!.at).toBe(3000);

    now = 4000;
    observer.observeHealth({ ready: true, checks: { migration: "pass", policy_store: "pass", network: "pass" } });
    expect(observer.snapshot().transitions.recovered).toEqual(["policy_store"]);
  });
});
