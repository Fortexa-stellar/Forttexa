import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock global.fetch — no browser wallet involved anywhere in this suite.
const fetchMock = vi.fn();
global.fetch = fetchMock;

// Mock heavy leaf dependencies (icons, UI kit, import/export panel).
vi.mock("lucide-react", () => ({ History: () => null }));

vi.mock("@/components/ui/alert", () => ({
  Alert: (props: Record<string, unknown>) => ({ type: "Alert", props }),
  AlertTitle: (props: Record<string, unknown>) => ({ type: "AlertTitle", props }),
  AlertDescription: (props: Record<string, unknown>) => ({ type: "AlertDescription", props }),
}));

vi.mock("@/components/ui/button", () => ({
  Button: (props: Record<string, unknown>) => ({ type: "Button", props }),
}));

vi.mock("@/components/ui/card", () => ({
  Card: (props: Record<string, unknown>) => ({ type: "Card", props }),
  CardHeader: (props: Record<string, unknown>) => ({ type: "CardHeader", props }),
  CardTitle: (props: Record<string, unknown>) => ({ type: "CardTitle", props }),
  CardDescription: (props: Record<string, unknown>) => ({ type: "CardDescription", props }),
  CardContent: (props: Record<string, unknown>) => ({ type: "CardContent", props }),
}));

vi.mock("@/components/ui/input", () => ({
  Input: (props: Record<string, unknown>) => ({ type: "Input", props }),
}));

vi.mock("@/components/policy-import-export", () => ({
  PolicyImportExport: () => null,
}));

// Session stub: operator role by default; individual tests can switch to viewer.
const sessionState = vi.hoisted(() => ({ loading: false, isOperator: true }));
vi.mock("@/lib/auth/use-auth-session", () => ({
  useAuthSession: () => ({
    loading: sessionState.loading,
    sessionLoading: sessionState.loading,
    isOperator: sessionState.isOperator,
  }),
}));

// Mock React state so the component can be driven without a DOM.
let hookIndex = 0;
const states: unknown[] = [];
const setters: Array<(value: unknown) => void> = [];
let mockEffectCb: (() => void) | null = null;

vi.mock("react", async () => {
  const original = await vi.importActual<typeof import("react")>("react");
  return {
    ...original,
    useState: (initialValue: unknown) => {
      const currentIndex = hookIndex;
      hookIndex++;
      if (states.length <= currentIndex) {
        const value =
          typeof initialValue === "function" ? (initialValue as () => unknown)() : initialValue;
        states.push(value);
        setters.push((newValue: unknown) => {
          if (typeof newValue === "function") {
            states[currentIndex] = (newValue as (prev: unknown) => unknown)(states[currentIndex]);
          } else {
            states[currentIndex] = newValue;
          }
        });
      }
      return [states[currentIndex], setters[currentIndex]];
    },
    useEffect: (effect: () => void) => {
      mockEffectCb = effect;
    },
    useCallback: (fn: unknown) => fn,
  };
});

import { PolicyEditor } from "./policy-editor";
import type { PolicyValidationGate } from "@/lib/policy/activation";
import type { SelectiveRestorePreview } from "@/lib/validation/diff";
import type { PolicyConfig } from "@/lib/types/domain";

const POLICY: PolicyConfig = {
  allowedDomains: ["api.example.com"],
  blockedDomains: ["malicious.com"],
  allowedTools: ["research-pro"],
  blockedTools: ["shadow-shell"],
  perTxCapXLM: 150,
  dailyCapXLM: 300,
  maxToolCallsPerDay: 10,
  riskThreshold: 80,
  allowedHours: { start: 6, end: 23 },
};

type MockResponse = { ok: boolean; status: number; body: unknown };
type FetchInit = { method?: string; body?: string };

function setupFetch(options: {
  validate?: MockResponse;
  policyPost?: MockResponse;
}) {
  fetchMock.mockImplementation(async (url: string, init?: FetchInit) => {
    const method = init?.method ?? "GET";

    if (url === "/api/policy/validate" && method === "POST") {
      const response = options.validate ?? { ok: false, status: 400, body: {} };
      return {
        ok: response.ok,
        status: response.status,
        json: async () => response.body,
      };
    }

    if (url === "/api/policy" && method === "POST") {
      const response = options.policyPost ?? { ok: false, status: 400, body: {} };
      return {
        ok: response.ok,
        status: response.status,
        json: async () => response.body,
      };
    }

    if (url === "/api/policy") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ policy: POLICY, updatedAt: "2026-09-30T00:00:00.000Z", version: 1 }),
      };
    }

    if (url.startsWith("/api/policy/history")) {
      return { ok: true, status: 200, json: async () => ({ entries: [] }) };
    }

    throw new Error(`Unexpected fetch: ${method} ${url}`);
  });
}

async function flush() {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

type Tree = { props?: Record<string, unknown> };

function renderEditor() {
  hookIndex = 0;
  return PolicyEditor({
    networkMatches: true,
    networkFingerprint: "testnet",
  }) as unknown as Tree;
}

function findByTestId(node: unknown, testId: string): Tree | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findByTestId(child, testId);
      if (hit) return hit;
    }
    return undefined;
  }
  if (node && typeof node === "object" && "props" in (node as Tree)) {
    const tree = node as Tree;
    if (tree.props?.["data-testid"] === testId) return tree;
    return findByTestId(tree.props?.children, testId);
  }
  return undefined;
}

function countByRole(node: unknown, role: string): number {
  if (Array.isArray(node)) return node.reduce((count, child) => count + countByRole(child, role), 0);
  if (node && typeof node === "object" && "props" in (node as Tree)) {
    const tree = node as Tree;
    return Number(tree.props?.role === role) + countByRole(tree.props?.children, role);
  }
  return 0;
}

function click(tree: Tree | undefined) {
  expect(tree).toBeDefined();
  const onClick = tree!.props!.onClick as () => void;
  onClick();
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

function policyPostCalls(): Array<{ url: string; init: FetchInit }> {
  return fetchMock.mock.calls
    .filter(
      ([url, init]) =>
        url === "/api/policy" && (init as FetchInit | undefined)?.method === "POST",
    )
    .map(([url, init]) => ({ url: url as string, init: init as FetchInit }));
}

// State slot indices for PolicyEditor's useState sequence (documented order).
const STATUS_INDEX = 8;
const VALIDATION_GATE_INDEX = 21;

const getStatus = () => states[STATUS_INDEX] as string;
const getGate = () => states[VALIDATION_GATE_INDEX] as PolicyValidationGate;

const HISTORICAL_POLICY: PolicyConfig = {
  ...POLICY,
  allowedDomains: ["legacy.example.com"],
  allowedTools: ["legacy-tool"],
  blockedTools: ["shadow-shell", "old-shell"],
};

const HISTORY_ENTRIES = [
  { version: 2, updatedAt: "2026-09-30T00:00:00.000Z", updatedBy: "operator", policy: POLICY },
  { version: 1, updatedAt: "2026-09-01T00:00:00.000Z", updatedBy: "operator", policy: HISTORICAL_POLICY },
];

function setupSelectiveFetch(options: {
  history?: typeof HISTORY_ENTRIES;
  currentPolicy?: PolicyConfig;
  currentVersion?: number;
  validate?: MockResponse;
  policyPost?: MockResponse;
} = {}) {
  const currentPolicy = options.currentPolicy ?? POLICY;
  const currentVersion = options.currentVersion ?? 2;

  fetchMock.mockImplementation(async (url: string, init?: FetchInit) => {
    const method = init?.method ?? "GET";

    if (url === "/api/stellar/network-config") {
      return { ok: true, status: 200, json: async () => ({ valid: true, fingerprint: "testnet" }) };
    }

    if (url === "/api/policy/validate" && method === "POST") {
      const response = options.validate ?? { ok: true, status: 200, body: { valid: true, data: currentPolicy } };
      return { ok: response.ok, status: response.status, json: async () => response.body };
    }

    if (url === "/api/policy" && method === "POST") {
      const response = options.policyPost ?? { ok: false, status: 400, body: {} };
      return { ok: response.ok, status: response.status, json: async () => response.body };
    }

    if (url === "/api/policy") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ policy: currentPolicy, updatedAt: "2026-09-30T00:00:00.000Z", version: currentVersion }),
      };
    }

    if (url.startsWith("/api/policy/history")) {
      return { ok: true, status: 200, json: async () => ({ entries: options.history ?? HISTORY_ENTRIES }) };
    }

    if (url.startsWith("/api/policy/rollback/preview")) {
      throw new Error("Rollback preview should not be called in selective restore tests.");
    }

    throw new Error(`Unexpected fetch: ${method} ${url}`);
  });
}

// Additional state slots appended after the existing PolicyEditor hooks.
const RESTORE_VERSION_INDEX = 23;
const RESTORE_SELECTED_INDEX = 24;
const RESTORE_PREVIEW_INDEX = 25;
const RESTORE_STATUS_INDEX = 26;

function changeInput(tree: Tree | undefined, value: string) {
  expect(tree).toBeDefined();
  (tree!.props!.onChange as (event: { target: { value: string } }) => void)({ target: { value } });
}

function changeCheckbox(tree: Tree | undefined) {
  expect(tree).toBeDefined();
  (tree!.props!.onChange as () => void)();
}

async function loadEditorWithSelectiveFetch(options?: Parameters<typeof setupSelectiveFetch>[0]) {
  setupSelectiveFetch(options);
  renderEditor();
  expect(mockEffectCb).not.toBeNull();
  mockEffectCb!();
  await flush();
  return renderEditor();
}

describe("PolicyEditor selective restore (#96)", () => {
  beforeEach(() => {
    hookIndex = 0;
    states.length = 0;
    setters.length = 0;
    mockEffectCb = null;
    fetchMock.mockReset();
    sessionState.loading = false;
    sessionState.isOperator = true;
  });

  it("previews and applies restoring a single selected list onto the current baseline", async () => {
    await loadEditorWithSelectiveFetch();

    click(findByTestId(renderEditor(), "selective-restore-version-1"));
    expect(states[RESTORE_VERSION_INDEX]).toBe(1);

    // Deselect every changed list except allowedTools.
    changeCheckbox(findByTestId(renderEditor(), "selective-restore-list-allowedDomains"));
    changeCheckbox(findByTestId(renderEditor(), "selective-restore-list-blockedTools"));
    click(findByTestId(renderEditor(), "preview-selective-restore"));

    const preview = states[RESTORE_PREVIEW_INDEX] as SelectiveRestorePreview;
    expect(preview).not.toBeNull();
    expect(preview.draft.allowedTools).toEqual(["legacy-tool"]);
    expect(preview.draft.allowedDomains).toEqual(POLICY.allowedDomains);
    expect(preview.diff.changes.map((change) => change.path)).toEqual([
      "allowedTools[legacy-tool]",
      "allowedTools[research-pro]",
    ]);

    const tree = renderEditor();
    const diffText = treeText(findByTestId(tree, "selective-restore-diff"));
    expect(diffText).toContain("allowedTools[legacy-tool]");
    expect(diffText).not.toContain("allowedDomains[legacy.example.com]");

    click(findByTestId(tree, "apply-selective-restore"));
    expect(states[3]).toBe("legacy-tool");
    expect(states[1]).toBe("api.example.com");
    expect(states[4]).toBe("shadow-shell");
    expect(getGate().status).toBe("idle");
    expect(policyPostCalls()).toHaveLength(0);
  });

  it("combines multiple selected lists into one draft preview", async () => {
    await loadEditorWithSelectiveFetch();

    click(findByTestId(renderEditor(), "selective-restore-version-1"));
    expect(states[RESTORE_SELECTED_INDEX]).toEqual([
      "allowedDomains",
      "allowedTools",
      "blockedTools",
    ]);
    click(findByTestId(renderEditor(), "preview-selective-restore"));

    const preview = states[RESTORE_PREVIEW_INDEX] as SelectiveRestorePreview;
    expect(preview.draft.allowedDomains).toEqual(["legacy.example.com"]);
    expect(preview.draft.allowedTools).toEqual(["legacy-tool"]);
    expect(preview.draft.blockedTools).toEqual(["shadow-shell", "old-shell"]);
    expect(preview.draft.blockedDomains).toEqual(POLICY.blockedDomains);

    const diffText = treeText(findByTestId(renderEditor(), "selective-restore-diff"));
    expect(diffText).toContain("allowedDomains[legacy.example.com]");
    expect(diffText).toContain("allowedTools[legacy-tool]");
    expect(diffText).toContain("blockedTools[old-shell]");

    click(findByTestId(renderEditor(), "apply-selective-restore"));
    expect(states[1]).toBe("legacy.example.com");
    expect(states[3]).toBe("legacy-tool");
    expect(states[4]).toBe("shadow-shell\nold-shell");
    expect(policyPostCalls()).toHaveLength(0);
  });

  it("cancels a selective restore preview without changing the draft", async () => {
    await loadEditorWithSelectiveFetch();

    click(findByTestId(renderEditor(), "selective-restore-version-1"));
    click(findByTestId(renderEditor(), "preview-selective-restore"));
    expect(states[RESTORE_PREVIEW_INDEX]).not.toBeNull();

    click(findByTestId(renderEditor(), "cancel-selective-restore"));

    expect(states[RESTORE_VERSION_INDEX]).toBeNull();
    expect(states[RESTORE_SELECTED_INDEX]).toEqual([]);
    expect(states[RESTORE_PREVIEW_INDEX]).toBeNull();
    expect(states[RESTORE_STATUS_INDEX]).toBe("Selective restore canceled. No changes were applied.");
    expect(states[1]).toBe("api.example.com");
    expect(states[3]).toBe("research-pro");
    expect(policyPostCalls()).toHaveLength(0);
  });

  it("invalidates the preview and reports a version conflict before save", async () => {
    await loadEditorWithSelectiveFetch({
      policyPost: {
        ok: false,
        status: 409,
        body: {
          error: "Policy was changed by another operator.",
          code: "POLICY_VERSION_CONFLICT",
          expectedVersion: 2,
          currentVersion: 3,
          currentUpdatedAt: "2026-10-01T00:00:00.000Z",
        },
      },
    });

    click(findByTestId(renderEditor(), "selective-restore-version-1"));
    click(findByTestId(renderEditor(), "preview-selective-restore"));
    click(findByTestId(renderEditor(), "apply-selective-restore"));

    // Applying only updates the draft; validation and explicit save are still needed.
    expect(policyPostCalls()).toHaveLength(0);
    click(findByTestId(renderEditor(), "validate-draft-button"));
    await flush();
    click(findByTestId(renderEditor(), "activate-policy-button"));
    await flush();

    expect(getStatus()).toBe("Conflict: server is at v3, your edit was based on v2.");
    expect(states[RESTORE_PREVIEW_INDEX]).toBeNull();
    expect(states[RESTORE_STATUS_INDEX]).toContain("version conflict");
    const tree = renderEditor();
    expect(treeText(tree)).toContain("Save conflict — another operator edited this policy");
    expect(policyPostCalls()).toHaveLength(1);
    expect(policyPostCalls()[0]!.init.body).toContain('"expectedVersion":2');
  });

  it("invalidates an existing preview when the baseline version changes on reload", async () => {
    await loadEditorWithSelectiveFetch();

    click(findByTestId(renderEditor(), "selective-restore-version-1"));
    click(findByTestId(renderEditor(), "preview-selective-restore"));
    expect(states[RESTORE_PREVIEW_INDEX]).not.toBeNull();

    // The server baseline moved to version 3 before the operator saved.
    setupSelectiveFetch({ currentVersion: 3 });
    click(findByTestId(renderEditor(), "reload-policy-button"));
    await flush();

    expect(states[RESTORE_VERSION_INDEX]).toBeNull();
    expect(states[RESTORE_PREVIEW_INDEX]).toBeNull();
    expect(states[6]).toBe(3);
    expect(policyPostCalls()).toHaveLength(0);
  });

  it("preserves viewer restrictions for selective restore controls", async () => {
    sessionState.isOperator = false;
    await loadEditorWithSelectiveFetch();

    const versionButton = findByTestId(renderEditor(), "selective-restore-version-1");
    expect(versionButton?.props?.disabled).toBe(true);

    // Bypassing the disabled button must not open a preview or change the draft.
    click(versionButton);
    expect(states[RESTORE_VERSION_INDEX]).toBeNull();
    expect(getStatus()).toContain("Viewer role is read-only");
    expect(policyPostCalls()).toHaveLength(0);
  });
});

describe("PolicyEditor activation gate", () => {
  beforeEach(() => {
    hookIndex = 0;
    states.length = 0;
    setters.length = 0;
    mockEffectCb = null;
    fetchMock.mockReset();
    sessionState.loading = false;
    sessionState.isOperator = true;
  });

  it("keeps activate disabled until the validate route accepts the draft", async () => {
    const apiMessage = "Too small: expected number to be >0";
    setupFetch({
      validate: {
        ok: false,
        status: 400,
        body: {
          valid: false,
          errors: [`perTxCapXLM: ${apiMessage}`],
          fieldErrors: { perTxCapXLM: [apiMessage] },
        },
      },
    });

    renderEditor();
    expect(mockEffectCb).not.toBeNull();
    mockEffectCb!();
    await flush();
    expect(getStatus()).toBe("Policy loaded.");

    // Gate is closed before any successful validation.
    let activateButton = findByTestId(renderEditor(), "activate-policy-button");
    expect(activateButton?.props?.disabled).toBe(true);

    // Run validation — it fails with the API's field errors.
    click(findByTestId(renderEditor(), "validate-draft-button"));
    await flush();

    expect(getGate().status).toBe("invalid");
    expect(getGate().fieldErrors).toEqual({ perTxCapXLM: [apiMessage] });

    activateButton = findByTestId(renderEditor(), "activate-policy-button");
    expect(activateButton?.props?.disabled).toBe(true);

    // The editor shows the API error for that rule, verbatim.
    const alert = findByTestId(renderEditor(), "policy-validation-status");
    expect(alert).toBeDefined();
    expect(treeText(alert)).toContain(`perTxCapXLM: ${apiMessage}`);
  });

  it("does not activate an invalid document, even if activate is triggered directly", async () => {
    setupFetch({
      validate: {
        ok: false,
        status: 422,
        body: {
          valid: false,
          errors: ['Duplicate rule identifier "dup.example.com" found in allowedDomains.'],
          code: "DUPLICATE_RULE_IDENTIFIER",
        },
      },
    });

    renderEditor();
    mockEffectCb!();
    await flush();

    // Bypass attempt: invoke the handler even though the button is disabled.
    click(findByTestId(renderEditor(), "activate-policy-button"));
    await flush();

    expect(policyPostCalls()).toHaveLength(0);
    expect(getGate().status).toBe("invalid");
    expect(getStatus()).toContain("Activation blocked");

    // The duplicate-rule API error is shown unmodified.
    expect(treeText(findByTestId(renderEditor(), "policy-validation-status"))).toContain(
      'Duplicate rule identifier "dup.example.com" found in allowedDomains.',
    );
  });

  it("activates a valid document exactly once", async () => {
    setupFetch({
      validate: { ok: true, status: 200, body: { valid: true, data: POLICY } },
      policyPost: {
        ok: true,
        status: 200,
        body: { policy: POLICY, updatedAt: "2026-09-30T01:00:00.000Z", version: 2 },
      },
    });

    renderEditor();
    mockEffectCb!();
    await flush();
    expect(getStatus()).toBe("Policy loaded.");

    // Validate the draft first.
    click(findByTestId(renderEditor(), "validate-draft-button"));
    await flush();
    expect(getGate().status).toBe("valid");

    const activateButton = findByTestId(renderEditor(), "activate-policy-button");
    expect(activateButton?.props?.disabled).toBe(false);

    click(activateButton);
    await flush();

    expect(getStatus()).toBe("Policy activated successfully.");
    const tree = renderEditor();
    const statusRegion = findByTestId(tree, "policy-status");
    expect(statusRegion?.props?.role).toBe("status");
    expect(treeText(statusRegion)).toContain("Policy activated successfully.");
    expect(countByRole(tree, "status")).toBe(1);
    expect(policyPostCalls()).toHaveLength(1);
    expect(policyPostCalls()[0].init.body).toContain('"expectedVersion":1');
  });

  it("announces save conflicts and reload outcomes in the existing status region", async () => {
    setupFetch({
      validate: { ok: true, status: 200, body: { valid: true, data: POLICY } },
      policyPost: {
        ok: false,
        status: 409,
        body: {
          error: "Policy was changed by another operator.",
          expectedVersion: 1,
          currentVersion: 2,
        },
      },
    });

    renderEditor();
    mockEffectCb!();
    await flush();

    click(findByTestId(renderEditor(), "validate-draft-button"));
    await flush();
    click(findByTestId(renderEditor(), "activate-policy-button"));
    await flush();

    expect(getStatus()).toBe("Conflict: server is at v2, your edit was based on v1.");
    let statusRegion = findByTestId(renderEditor(), "policy-status");
    expect(statusRegion?.props?.role).toBe("status");
    expect(treeText(statusRegion)).toContain("Conflict: server is at v2, your edit was based on v1.");
    expect(treeText(renderEditor())).toContain("Save conflict — another operator edited this policy");

    click(findByTestId(renderEditor(), "reload-latest-policy-button"));
    await flush();

    expect(getStatus()).toBe(
      "Reloaded latest policy from server. Local edits discarded — please re-enter your changes.",
    );
    statusRegion = findByTestId(renderEditor(), "policy-status");
    expect(statusRegion?.props?.role).toBe("status");
    expect(treeText(statusRegion)).toContain(
      "Reloaded latest policy from server. Local edits discarded — please re-enter your changes.",
    );
  });
});
