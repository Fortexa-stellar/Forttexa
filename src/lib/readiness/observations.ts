import type { ReadinessCheckName } from "@/lib/readiness/gate";

/** Bounded in-memory history: older samples are dropped first. */
export const READINESS_HISTORY_LIMIT = 20;

export const READINESS_CHECK_NAMES: readonly ReadinessCheckName[] = [
  "migration",
  "policy_store",
  "network",
] as const;

export type CheckState = "pass" | "fail" | "unknown";

export type ReadinessSample = {
  /** Injectable clock value, epoch milliseconds. */
  at: number;
  /** False when the health response itself was unavailable. */
  available: boolean;
  checks: Record<ReadinessCheckName, CheckState>;
};

export type ReadinessTransitions = {
  newlyFailed: ReadinessCheckName[];
  recovered: ReadinessCheckName[];
};

export type ReadinessObservation = {
  /** Bounded sample history, newest last. */
  history: ReadinessSample[];
  /** Last known pass/fail per check; unknown samples never overwrite it. */
  lastKnown: Partial<Record<ReadinessCheckName, Exclude<CheckState, "unknown">>> | null;
  transitions: ReadinessTransitions;
};

function unknownChecks(): Record<ReadinessCheckName, CheckState> {
  return { migration: "unknown", policy_store: "unknown", network: "unknown" };
}

export const EMPTY_READINESS_OBSERVATION: ReadinessObservation = {
  history: [],
  lastKnown: null,
  transitions: { newlyFailed: [], recovered: [] },
};

/** Sample for a health request that failed or returned a non-2xx response. */
export function unavailableReadinessSample(at: number): ReadinessSample {
  return { at, available: false, checks: unknownChecks() };
}

/**
 * Turn a health response body into a sample. A body without a readable
 * `checks` map is unknown, except the legacy `ready: true` shape which maps
 * to all checks passing.
 */
export function readinessSampleFromHealthBody(body: unknown, at: number): ReadinessSample {
  const payload = (body ?? {}) as { checks?: unknown; ready?: unknown };

  if (payload.checks && typeof payload.checks === "object") {
    const raw = payload.checks as Record<string, unknown>;
    const checks = unknownChecks();
    for (const name of READINESS_CHECK_NAMES) {
      const value = raw[name];
      checks[name] = value === "pass" ? "pass" : value === "fail" ? "fail" : "unknown";
    }
    return { at, available: true, checks };
  }

  if (payload.ready === true) {
    return {
      at,
      available: true,
      checks: { migration: "pass", policy_store: "pass", network: "pass" },
    };
  }

  return { at, available: false, checks: unknownChecks() };
}

/**
 * Fold one sample into the bounded observation state.
 *
 * - A valid sample compares each check with the last KNOWN value, so
 *   previously failed checks that were only interrupted by an unavailable
 *   response do not show up as newly failed again.
 * - An unavailable sample is recorded as unknown and never marks a check as
 *   recovered or newly failed. The action gate is driven by readiness, not by
 *   these transitions, so it stays closed while the health response is unknown.
 */
export function recordReadinessSample(
  state: ReadinessObservation,
  sample: ReadinessSample,
  limit: number = READINESS_HISTORY_LIMIT,
): ReadinessObservation {
  const max = Math.max(1, limit);
  const history = [...state.history, sample].slice(-max);

  if (!sample.available) {
    return {
      history,
      lastKnown: state.lastKnown,
      transitions: { newlyFailed: [], recovered: [] },
    };
  }

  const newlyFailed: ReadinessCheckName[] = [];
  const recovered: ReadinessCheckName[] = [];
  const previous = state.lastKnown;
  const nextKnown: Partial<Record<ReadinessCheckName, Exclude<CheckState, "unknown">>> = {
    ...(previous ?? {}),
  };

  for (const name of READINESS_CHECK_NAMES) {
    const current = sample.checks[name];
    if (current === "unknown") {
      continue;
    }

    const prior = previous?.[name];
    if (current === "fail" && prior !== "fail") {
      newlyFailed.push(name);
    } else if (current === "pass" && prior === "fail") {
      recovered.push(name);
    }
    nextKnown[name] = current;
  }

  return {
    history,
    lastKnown: nextKnown,
    transitions: { newlyFailed, recovered },
  };
}

export type ReadinessClock = () => number;

/**
 * Small stateful observer with an injectable clock. Useful in tests and in
 * callers that need deterministic timestamps for consecutive samples.
 */
export function createReadinessObserver(clock: ReadinessClock = Date.now) {
  let state = EMPTY_READINESS_OBSERVATION;

  return {
    observeHealth(body: unknown): ReadinessObservation {
      state = recordReadinessSample(state, readinessSampleFromHealthBody(body, clock()));
      return state;
    },
    observeUnavailable(): ReadinessObservation {
      state = recordReadinessSample(state, unavailableReadinessSample(clock()));
      return state;
    },
    snapshot(): ReadinessObservation {
      return state;
    },
  };
}
