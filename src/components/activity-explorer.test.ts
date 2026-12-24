import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AuditEntry } from "@/lib/types/domain";

// Mock React hooks so the client component can be driven without a DOM, using
// the same index-addressed approach as the other component tests.
let hookIndex = 0;
let refIndex = 0;
const states: unknown[] = [];
const setters: Array<(value: unknown) => void> = [];
const refs: Array<{ current: unknown }> = [];

type PendingEffect = { cb: () => void | (() => void); deps: unknown[] };
type MountedEffect = { deps: unknown[]; cleanup?: () => void };
let pendingEffects: PendingEffect[] = [];
let mountedEffects: MountedEffect[] = [];

vi.mock("react", async () => {
  const original = await vi.importActual<typeof import("react")>("react");
  return {
    ...original,
    useState: (initialValue: unknown) => {
      const index = hookIndex;
      hookIndex += 1;
      if (states.length <= index) {
        const value =
          typeof initialValue === "function" ? (initialValue as () => unknown)() : initialValue;
        states.push(value);
        setters.push((next: unknown) => {
          states[index] =
            typeof next === "function" ? (next as (prev: unknown) => unknown)(states[index]) : next;
        });
      }
      return [states[index], setters[index]];
    },
    useRef: (initialValue: unknown) => {
      const index = refIndex;
      refIndex += 1;
      if (refs.length <= index) {
        refs.push({ current: initialValue });
      }
      return refs[index];
    },
    useEffect: (cb: () => void | (() => void), deps?: unknown[]) => {
      pendingEffects.push({ cb, deps: deps ?? [] });
    },
  };
});

import { ActivityExplorer } from "@/components/activity-explorer";

type Tree = { type?: unknown; props?: Record<string, unknown> };

const fetchMock = vi.fn();
global.fetch = fetchMock as unknown as typeof fetch;

function makeEntry(id: string, decision: AuditEntry["decision"] = "APPROVE"): AuditEntry {
  return {
    id,
    timestamp: "2026-01-15T12:30:00.000Z",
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

function resetHooks() {
  hookIndex = 0;
  refIndex = 0;
  states.length = 0;
  setters.length = 0;
  refs.length = 0;
  pendingEffects = [];
  mountedEffects = [];
}

function paint(props: {
  initialEntries?: AuditEntry[];
  initialNextCursor?: string | null;
} = {}): Tree {
  hookIndex = 0;
  refIndex = 0;
  pendingEffects = [];
  ActivityExplorer(props);

  let ran = false;
  for (let i = 0; i < pendingEffects.length; i += 1) {
    const next = pendingEffects[i]!;
    const previous = mountedEffects[i];
    const changed =
      !previous ||
      previous.deps.length !== next.deps.length ||
      next.deps.some((dep, j) => !Object.is(dep, previous.deps[j]));
    if (changed) {
      previous?.cleanup?.();
      const cleanup = next.cb();
      mountedEffects[i] = {
        deps: next.deps,
        cleanup: typeof cleanup === "function" ? cleanup : undefined,
      };
      ran = true;
    }
  }

  hookIndex = 0;
  refIndex = 0;
  pendingEffects = [];
  const tree = ActivityExplorer(props);
  return ran ? tree : tree;
}

async function flush() {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function response(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function treeText(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(treeText).join("");
  if (node && typeof node === "object" && "props" in (node as Tree)) {
    return treeText((node as Tree).props?.children);
  }
  return "";
}

function findByProp(
  node: unknown,
  predicate: (props: Record<string, unknown>) => boolean,
): Tree | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findByProp(child, predicate);
      if (hit) return hit;
    }
    return undefined;
  }
  if (node && typeof node === "object" && "props" in (node as Tree)) {
    const tree = node as Tree;
    if (tree.props && predicate(tree.props)) return tree;
    return findByProp(tree.props?.children, predicate);
  }
  return undefined;
}

function findByAriaLabel(tree: unknown, label: string) {
  return findByProp(tree, (props) => props["aria-label"] === label);
}

function findLoadMore(tree: unknown) {
  return findByProp(
    tree,
    (props) =>
      typeof props.onClick === "function" && treeText(props.children).includes("Load more"),
  );
}

function findExportHref(tree: unknown): string | undefined {
  const node = findByProp(
    tree,
    (props) => typeof props.href === "string" && props.href.includes("/api/audit/export"),
  );
  return node?.props?.href as string | undefined;
}

function fire(node: Tree | undefined, prop: string, arg?: unknown) {
  const handler = node?.props?.[prop];
  if (typeof handler !== "function") {
    throw new Error(`Expected handler ${prop}`);
  }
  (handler as (value?: unknown) => void)(arg);
}

function timelineEntryIds(tree: unknown): string[] {
  const node = findByProp(tree, (props) => Array.isArray(props.entries));
  const entries = node?.props?.entries as AuditEntry[] | undefined;
  return (entries ?? []).map((entry) => entry.id);
}

beforeEach(() => {
  resetHooks();
  fetchMock.mockReset();
});

describe("ActivityExplorer", () => {
  it("starts with one bounded page and loads the next page via nextCursor", async () => {
    const page2 = deferred<ReturnType<typeof response>>();
    fetchMock.mockReturnValueOnce(page2.promise);

    let tree = paint({
      initialEntries: [makeEntry("a"), makeEntry("b")],
      initialNextCursor: "2",
    });
    expect(timelineEntryIds(tree)).toEqual(["a", "b"]);
    expect(fetchMock).not.toHaveBeenCalled();

    fire(findLoadMore(tree), "onClick");
    await flush();

    expect(fetchMock).toHaveBeenCalledWith("/api/audit?limit=50&cursor=2");

    page2.resolve(
      response({ entries: [makeEntry("c")], pagination: { limit: 50, offset: 2, nextCursor: null } }),
    );
    await flush();
    tree = paint({
      initialEntries: [makeEntry("a"), makeEntry("b")],
      initialNextCursor: "2",
    });

    expect(timelineEntryIds(tree)).toEqual(["a", "b", "c"]);
    expect(findLoadMore(tree)).toBeUndefined();
  });

  it("resets on a filter change and ignores a late page from the old filter", async () => {
    const oldPage = deferred<ReturnType<typeof response>>();
    const filteredPage = deferred<ReturnType<typeof response>>();
    fetchMock.mockReturnValueOnce(oldPage.promise).mockReturnValueOnce(filteredPage.promise);

    let tree = paint({
      initialEntries: [makeEntry("a")],
      initialNextCursor: "1",
    });

    fire(findLoadMore(tree), "onClick");
    await flush();

    const decisionSelect = findByAriaLabel(tree, "Decision");
    fire(decisionSelect, "onChange", { target: { value: "BLOCK" } });
    tree = paint({
      initialEntries: [makeEntry("a")],
      initialNextCursor: "1",
    });

    expect(fetchMock).toHaveBeenLastCalledWith("/api/audit?decision=BLOCK&limit=50");

    filteredPage.resolve(
      response({
        entries: [makeEntry("blocked", "BLOCK")],
        pagination: { limit: 50, offset: 0, nextCursor: null },
      }),
    );
    await flush();
    tree = paint({
      initialEntries: [makeEntry("a")],
      initialNextCursor: "1",
    });

    expect(timelineEntryIds(tree)).toEqual(["blocked"]);

    // The first page belongs to the previous filter and arrives late.
    oldPage.resolve(
      response({ entries: [makeEntry("stale")], pagination: { limit: 50, offset: 1, nextCursor: "2" } }),
    );
    await flush();
    tree = paint({
      initialEntries: [makeEntry("a")],
      initialNextCursor: "1",
    });

    expect(timelineEntryIds(tree)).toEqual(["blocked"]);
  });

  it("ignores an older filter response that arrives after a newer filter request", async () => {
    const blockPage = deferred<ReturnType<typeof response>>();
    const approvePage = deferred<ReturnType<typeof response>>();
    fetchMock.mockReturnValueOnce(blockPage.promise).mockReturnValueOnce(approvePage.promise);

    let tree = paint({ initialEntries: [makeEntry("initial")] });

    fire(findByAriaLabel(tree, "Decision"), "onChange", { target: { value: "BLOCK" } });
    paint({ initialEntries: [makeEntry("initial")] });
    tree = paint({ initialEntries: [makeEntry("initial")] });

    fire(findByAriaLabel(tree, "Decision"), "onChange", { target: { value: "APPROVE" } });
    paint({ initialEntries: [makeEntry("initial")] });
    tree = paint({ initialEntries: [makeEntry("initial")] });

    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/audit?decision=BLOCK&limit=50");
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/audit?decision=APPROVE&limit=50");

    approvePage.resolve(
      response({
        entries: [makeEntry("approved", "APPROVE")],
        pagination: { limit: 50, offset: 0, nextCursor: null },
      }),
    );
    await flush();
    tree = paint({ initialEntries: [makeEntry("initial")] });
    expect(timelineEntryIds(tree)).toEqual(["approved"]);

    blockPage.resolve(
      response({
        entries: [makeEntry("blocked-late", "BLOCK")],
        pagination: { limit: 50, offset: 0, nextCursor: null },
      }),
    );
    await flush();
    tree = paint({ initialEntries: [makeEntry("initial")] });

    expect(timelineEntryIds(tree)).toEqual(["approved"]);
  });

  it("shows the validator error for an invalid date", async () => {
    fetchMock.mockResolvedValueOnce(
      response({ error: "Invalid 'from' date. Use ISO 8601 format (e.g. 2025-01-01T00:00:00Z)." }, 400),
    );

    let tree = paint({ initialEntries: [makeEntry("a")] });

    fire(findByAriaLabel(tree, "From date (UTC)"), "onChange", { target: { value: "not-a-date" } });
    tree = paint({ initialEntries: [makeEntry("a")] });
    await flush();
    tree = paint({ initialEntries: [makeEntry("a")] });

    expect(fetchMock).toHaveBeenCalledWith("/api/audit?from=not-a-date&limit=50");
    const alert = findByProp(tree, (props) => props.role === "alert");
    expect(treeText(alert)).toContain("Invalid 'from' date");
    expect(timelineEntryIds(tree)).toEqual([]);
  });

  it("passes the same bounds and decision to the timeline query and the scope=mine export", async () => {
    fetchMock.mockResolvedValue(
      response({ entries: [], pagination: { limit: 50, offset: 0, nextCursor: null } }),
    );

    let tree = paint({ initialEntries: [] });

    fire(findByAriaLabel(tree, "From date (UTC)"), "onChange", { target: { value: "2026-01-01" } });
    tree = paint({ initialEntries: [] });
    fire(findByAriaLabel(tree, "To date (UTC)"), "onChange", { target: { value: "2026-01-31" } });
    tree = paint({ initialEntries: [] });
    fire(findByAriaLabel(tree, "Decision"), "onChange", { target: { value: "APPROVE" } });
    tree = paint({ initialEntries: [] });
    await flush();
    tree = paint({ initialEntries: [] });

    const timelineUrl = new URL(fetchMock.mock.calls.at(-1)![0] as string, "http://localhost");
    const exportUrl = new URL(findExportHref(tree)!, "http://localhost");

    expect(timelineUrl.searchParams.get("from")).toBe("2026-01-01T00:00:00.000Z");
    expect(timelineUrl.searchParams.get("to")).toBe("2026-01-31T23:59:59.999Z");
    expect(timelineUrl.searchParams.get("decision")).toBe("APPROVE");

    expect(exportUrl.pathname).toBe("/api/audit/export");
    expect(exportUrl.searchParams.get("scope")).toBe("mine");
    expect(exportUrl.searchParams.get("format")).toBe("csv");
    expect(exportUrl.searchParams.get("from")).toBe(timelineUrl.searchParams.get("from"));
    expect(exportUrl.searchParams.get("to")).toBe(timelineUrl.searchParams.get("to"));
    expect(exportUrl.searchParams.get("decision")).toBe(timelineUrl.searchParams.get("decision"));
  });
});
