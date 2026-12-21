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

const STELLAR_PUBLIC_KEY = /^G[A-Z2-7]{55}$/u;

/**
 * Payment parameters carried by the decision request. The same comparison is
 * evaluated by live decisions and by policy simulations so both paths agree.
 */
export interface PaymentComparison {
  asset: string;
  amount: number | string;
  destination: string;
  memo: string;
  network: string;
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

function evaluatePaymentComparison(
  action: AgentAction,
  policy: PolicyConfig,
  payment: PaymentComparison,
): PolicyTrigger[] {
  const triggers: PolicyTrigger[] = [];
  const destination = payment.destination.trim().toUpperCase();

  if (payment.asset !== "native") {
    triggers.push({
      code: "UNSUPPORTED_ASSET",
      message: `Payment asset ${payment.asset} is not supported.`,
      severity: "high",
    });
  }

  if (!STELLAR_PUBLIC_KEY.test(destination)) {
    triggers.push({
      code: "INVALID_DESTINATION",
      message: "Payment destination is not a valid Stellar public key.",
      severity: "high",
    });
  }

  const actionAmount = readAmountStroops(action.amountXLM);
  const paymentAmount = readAmountStroops(payment.amount);
  if (actionAmount === null || paymentAmount === null || actionAmount !== paymentAmount) {
    triggers.push({
      code: "PAYMENT_AMOUNT_MISMATCH",
      message: "Payment amount does not match the evaluated action amount.",
      severity: "high",
    });
  }

  if (payment.network !== "testnet") {
    triggers.push({
      code: "UNSUPPORTED_NETWORK",
      message: `Payment network ${payment.network} is not supported.`,
      severity: "high",
    });
  }

  const memoRequired = (policy.memoRequiredDestinations ?? []).some(
    (entry) => entry.trim().toUpperCase() === destination,
  );
  if (memoRequired && payment.memo.trim().length === 0) {
    triggers.push({
      code: "MEMO_REQUIRED_MISSING",
      message: "Destination requires a non-empty payment memo.",
      severity: "high",
    });
  }

  return triggers;
}

/** Primary rule id for a decision result: first policy trigger, else finding, else null. */
export function getPrimaryRuleId(result: DecisionResult): string | null {
  if (result.primaryRuleId !== undefined) {
    return result.primaryRuleId;
  }
  return result.triggeredPolicies[0]?.code ?? result.riskFindings[0]?.code ?? result.reasonCode ?? null;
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
  payment?: PaymentComparison,
): Promise<DecisionResult> {
  const policyResult = evaluatePolicy(action, policy, usage);
  // The analyzer and the blocklist are independent checks: an allow is only
  // possible when both allow the destination. A deny from either blocks.
  const [security, blocklist] = await Promise.all([
    evaluateSecurity(action),
    checkBlocklist(action.domain),
  ]);

  const paymentTriggers = payment
    ? evaluatePaymentComparison(action, policy, payment)
    : [];
  const triggeredPolicies = [...policyResult.triggers, ...paymentTriggers];
  const paymentBlock = paymentTriggers.some((trigger) => trigger.severity === "high");

  const analyzerDeny = security.findings.find(
    (finding) => finding.severity === "high",
  );
  const denyReasonCode = analyzerDeny?.code ?? blocklist.reasonCode ?? undefined;
  const securityDeny = Boolean(analyzerDeny) || !blocklist.allow;
  const mediumSecurityFinding = security.findings.some(
    (finding) => finding.severity === "medium",
  );

  let decision: DecisionResult["decision"] = "APPROVE";

  if (policyResult.hardBlock || securityDeny || paymentBlock) {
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

  const primaryRuleId =
    triggeredPolicies[0]?.code ??
    security.findings[0]?.code ??
    denyReasonCode ??
    null;

  const result: DecisionResult = {
    decision,
    explanation: "",
    triggeredPolicies,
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
