import { evaluatePolicy, readAmountStroops } from "@/lib/policy/engine";
import { evaluateSecurity } from "@/lib/security/analyzer";
import { checkBlocklist } from "@/lib/security/blocklist";
import type {
  AgentAction,
  DailyUsage,
  DecisionResult,
  PolicyConfig,
  PolicyTrigger,
} from "@/lib/types/domain";

/** Payment parameters that must agree with the action before an allow. */
export interface PaymentComparison {
  asset: string;
  amount: number | string;
  destination: string;
  memo?: string;
  network: string;
}

const STELLAR_ACCOUNT_SHAPE = /^G[A-Z2-7]{55}$/;

function decideExplanation(result: DecisionResult): string {
  if (result.decision === "BLOCK") {
    return "Fortexa blocked this action because policy and security controls indicate a materially unsafe payment/tool operation.";
  }

  if (result.decision === "REQUIRE_APPROVAL") {
    return "Fortexa flagged this as high impact. Manual approval is required before economic execution.";
  }

  if (result.decision === "WARN") {
    return "Fortexa allows this action with caution. Risk signals were detected and logged for operator review.";
  }

  return "Fortexa approved this action. Policy checks and risk analysis are within trusted operating bounds.";
}

/** Payment amount stored on an allowing decision, as a stroop integer string. */
export function decisionAmountStroops(amountXLM: number): string | null {
  const stroops = readAmountStroops(amountXLM);
  return stroops === null ? null : stroops.toString();
}

/** First rule/finding id that explains a decision, or null for a clean allow. */
export function getPrimaryRuleId(result: Pick<DecisionResult, "primaryRuleId" | "triggeredPolicies">): string | null {
  if (typeof result.primaryRuleId === "string" || result.primaryRuleId === null) {
    return result.primaryRuleId;
  }
  return result.triggeredPolicies[0]?.code ?? null;
}

function canonicalDestination(value: string): string {
  return value.trim().toUpperCase();
}

/**
 * Compare the payment that will be built/submitted with the action that was
 * evaluated. Any mismatch blocks instead of approving a different payment.
 */
function paymentTriggers(action: AgentAction, policy: PolicyConfig, payment: PaymentComparison): PolicyTrigger[] {
  const triggers: PolicyTrigger[] = [];

  if (payment.asset !== "native") {
    triggers.push({
      code: "UNSUPPORTED_ASSET",
      message: "Payment asset is not supported by policy.",
      severity: "high",
    });
  }

  const paymentAmount = typeof payment.amount === "number" ? payment.amount : Number(payment.amount);
  if (!Number.isFinite(paymentAmount) || paymentAmount !== action.amountXLM) {
    triggers.push({
      code: "PAYMENT_AMOUNT_MISMATCH",
      message: "Payment amount does not match the evaluated action.",
      severity: "high",
    });
  }

  const destination = canonicalDestination(payment.destination);
  if (!STELLAR_ACCOUNT_SHAPE.test(destination)) {
    triggers.push({
      code: "INVALID_DESTINATION",
      message: "Payment destination is not a valid Stellar public key.",
      severity: "high",
    });
  }

  const memoRequired = (policy.memoRequiredDestinations ?? [])
    .map(canonicalDestination)
    .includes(destination);
  if (memoRequired && !(payment.memo ?? "").trim()) {
    triggers.push({
      code: "MEMO_REQUIRED_MISSING",
      message: "This destination requires a memo before payment.",
      severity: "high",
    });
  }

  return triggers;
}

export async function evaluateDecision(
  action: AgentAction,
  policy: PolicyConfig,
  usage: DailyUsage,
  payment?: PaymentComparison,
): Promise<DecisionResult> {
  const policyResult = evaluatePolicy(action, policy, usage);
  const comparisonTriggers = payment ? paymentTriggers(action, policy, payment) : [];
  const triggers = [...policyResult.triggers, ...comparisonTriggers];
  const comparisonHardBlock = comparisonTriggers.some((trigger) => trigger.severity === "high");

  // The analyzer and the blocklist are independent checks: an allow is only
  // possible when both allow the destination. A deny from either blocks.
  const [security, blocklist] = await Promise.all([
    evaluateSecurity(action),
    checkBlocklist(action.domain),
  ]);

  const analyzerDeny = security.findings.find(
    (finding) => finding.severity === "high",
  );
  const denyReasonCode = analyzerDeny?.code ?? blocklist.reasonCode ?? undefined;
  const securityDeny = Boolean(analyzerDeny) || !blocklist.allow;
  const mediumSecurityFinding = security.findings.some(
    (finding) => finding.severity === "medium",
  );

  let decision: DecisionResult["decision"] = "APPROVE";

  if (policyResult.hardBlock || comparisonHardBlock || securityDeny) {
    decision = "BLOCK";
  } else if (
    policyResult.requireApproval ||
    security.riskScore >= policy.riskThreshold
  ) {
    decision = "REQUIRE_APPROVAL";
  } else if (policyResult.warning || mediumSecurityFinding) {
    decision = "WARN";
  }

  // If analyzer is degraded (timeout or error), escalate decision conservatively:
  // - APPROVE -> WARN (alert operator to degraded state)
  // - WARN -> REQUIRE_APPROVAL (be more protective)
  // - REQUIRE_APPROVAL/BLOCK -> stay same (already conservative)
  if (security.analyzerStatus.isDegraded) {
    if (decision === "APPROVE") {
      decision = "WARN";
    } else if (decision === "WARN") {
      decision = "REQUIRE_APPROVAL";
    }
  }

  const primaryRuleId = triggers[0]?.code ?? security.findings[0]?.code ?? null;

  const result: DecisionResult = {
    decision,
    explanation: "",
    triggeredPolicies: triggers,
    riskScore: security.riskScore,
    riskFindings: security.findings,
    requiresManualApproval: decision === "REQUIRE_APPROVAL",
    analyzerStatus: security.analyzerStatus,
    primaryRuleId,
    ...(denyReasonCode ? { reasonCode: denyReasonCode } : {}),
  };

  result.explanation = decideExplanation(result);

  return result;
}

/** Build the payment comparison input from /api/decision quote fields. */
export function buildPaymentComparisonFromQuoteInput(input: {
  destination: string;
  amountXLM: number;
  memo?: string;
  network?: string;
  asset?: string;
}): PaymentComparison {
  return {
    destination: input.destination,
    amount: input.amountXLM,
    asset: input.asset ?? "native",
    memo: input.memo,
    network: input.network ?? "testnet",
  };
}
import { evaluatePolicy, readAmountStroops } from "@/lib/policy/engine";
import { evaluateSecurity } from "@/lib/security/analyzer";
import { checkBlocklist } from "@/lib/security/blocklist";
import type {
  AgentAction,
  DailyUsage,
  DecisionResult,
  PolicyConfig,
} from "@/lib/types/domain";

/**
 * Optional payment comparison carried by simulation and live decision calls.
 * Kept exported here so existing simulation cases and callers share one type.
 */
export interface PaymentComparison {
  asset: string;
  amount: number | string;
  destination: string;
  memo?: string;
  network?: string;
}

/** First policy trigger code, else first risk finding code, else reason code. */
export function getPrimaryRuleId(result: DecisionResult): string | null {
  return (
    result.triggeredPolicies[0]?.code ??
    result.riskFindings[0]?.code ??
    result.reasonCode ??
    null
  );
}

function decideExplanation(result: DecisionResult): string {
  if (result.decision === "BLOCK") {
    return "Fortexa blocked this action because policy and security controls indicate a materially unsafe payment/tool operation.";
  }

  if (result.decision === "REQUIRE_APPROVAL") {
    return "Fortexa flagged this as high impact. Manual approval is required before economic execution.";
  }

  if (result.decision === "WARN") {
    return "Fortexa allows this action with caution. Risk signals were detected and logged for operator review.";
  }

  return "Fortexa approved this action. Policy checks and risk analysis are within trusted operating bounds.";
}

/** Payment amount stored on an allowing decision, as a stroop integer string. */
export function decisionAmountStroops(amountXLM: number): string | null {
  const stroops = readAmountStroops(amountXLM);
  return stroops === null ? null : stroops.toString();
}

export async function evaluateDecision(
  action: AgentAction,
  policy: PolicyConfig,
  usage: DailyUsage,
  _payment?: PaymentComparison,
): Promise<DecisionResult> {
  const policyResult = evaluatePolicy(action, policy, usage);
  // The analyzer and the blocklist are independent checks: an allow is only
  // possible when both allow the destination. A deny from either blocks.
  const [security, blocklist] = await Promise.all([
    evaluateSecurity(action),
    checkBlocklist(action.domain),
  ]);

  const analyzerDeny = security.findings.find(
    (finding) => finding.severity === "high",
  );
  const denyReasonCode = analyzerDeny?.code ?? blocklist.reasonCode ?? undefined;
  const securityDeny = Boolean(analyzerDeny) || !blocklist.allow;
  const mediumSecurityFinding = security.findings.some(
    (finding) => finding.severity === "medium",
  );

  let decision: DecisionResult["decision"] = "APPROVE";

  if (policyResult.hardBlock || securityDeny) {
    decision = "BLOCK";
  } else if (
    policyResult.requireApproval ||
    security.riskScore >= policy.riskThreshold
  ) {
    decision = "REQUIRE_APPROVAL";
  } else if (policyResult.warning || mediumSecurityFinding) {
    decision = "WARN";
  }

  // If analyzer is degraded (timeout or error), escalate decision conservatively:
  // - APPROVE -> WARN (alert operator to degraded state)
  // - WARN -> REQUIRE_APPROVAL (be more protective)
  // - REQUIRE_APPROVAL/BLOCK -> stay same (already conservative)
  if (security.analyzerStatus.isDegraded) {
    if (decision === "APPROVE") {
      decision = "WARN";
    } else if (decision === "WARN") {
      decision = "REQUIRE_APPROVAL";
    }
  }

  const result: DecisionResult = {
    decision,
    explanation: "",
    triggeredPolicies: policyResult.triggers,
    riskScore: security.riskScore,
    riskFindings: security.findings,
    requiresManualApproval: decision === "REQUIRE_APPROVAL",
    analyzerStatus: security.analyzerStatus,
    ...(denyReasonCode ? { reasonCode: denyReasonCode } : {}),
  };

  result.explanation = decideExplanation(result);

  return result;
}
