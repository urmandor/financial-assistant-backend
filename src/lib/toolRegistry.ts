import type {
  ApprovalContext,
  BatchApprovalEvaluation,
  ChatFunctionCall,
  Intent,
  RiskAssessment,
  ToolAccessPolicy,
  ToolRiskAssessor,
  ToolSpec,
} from "./chatTypes";
import { TOOL_DECLARATIONS } from "./gemini";

export const DEFAULT_MONETARY_THRESHOLD_PKR = 25000;

/**
 * Explicit mapping of tools whose primary money-movement / balance argument
 * should be evaluated against monetary approval thresholds.
 * Plan/assumption tools intentionally excluded because `value` is context-dependent.
 */
export const MONETARY_ARGUMENTS = {
  log_transaction: "amount",
  contribute_to_bucket: "amount",
  draw_from_bucket: "amount",
  record_person_transfer: "amount",
  record_repayment: "amount",
  update_transaction: "new_amount",
  set_bucket_balance: "balance",
} as const;

export type MonetaryToolName = keyof typeof MONETARY_ARGUMENTS;

function assessMonetaryRisk(toolName: MonetaryToolName): ToolRiskAssessor {
  const argKey = MONETARY_ARGUMENTS[toolName];
  return (args, ctx) => {
    const raw = args?.[argKey];
    const amount = raw !== undefined && raw !== null ? Number(raw) : NaN;
    if (!Number.isNaN(amount) && amount >= ctx.amountThresholdPKR) {
      return {
        requiresApproval: true,
        reasons: [`High-value amount (PKR ${Math.round(amount).toLocaleString("en-US")})`],
      };
    }
    return { requiresApproval: false, reasons: [] };
  };
}

const assessUpdateTransactionRisk: ToolRiskAssessor = (args, ctx) => {
  const reasons: string[] = [];
  if (args?.new_kind) {
    reasons.push(`Changes transaction kind to "${String(args.new_kind)}"`);
  }
  const monetary = assessMonetaryRisk("update_transaction")(args, ctx);
  reasons.push(...monetary.reasons);
  return { requiresApproval: reasons.length > 0, reasons };
};

const assessTagTransactionsRisk: ToolRiskAssessor = (args) => {
  const reasons: string[] = [];
  const hasFilter = Boolean(
    args?.merchant_contains || args?.category || args?.from || args?.to
  );
  if (hasFilter) {
    reasons.push("Filter-based bulk transaction tagging");
  } else if (Array.isArray(args?.ids) && args.ids.length > 3) {
    reasons.push(`Tags ${args.ids.length} transactions at once`);
  }
  return { requiresApproval: reasons.length > 0, reasons };
};

const assessRuleOverwriteRisk: ToolRiskAssessor = (args) => {
  const reasons: string[] = [];
  if (String(args?.apply_to_existing ?? "").trim().toLowerCase() === "all") {
    reasons.push("Overwrites categories on all matching historical transactions");
  }
  if (args?.overwrite_existing_rules === true) {
    reasons.push("Overwrites existing category rules");
  }
  return { requiresApproval: reasons.length > 0, reasons };
};

const assessRenameCategoryRisk: ToolRiskAssessor = (args) => {
  if (args?.merge === true) {
    return {
      requiresApproval: true,
      reasons: ["Merges category into an existing category (irreversible)"],
    };
  }
  return { requiresApproval: false, reasons: [] };
};

const assessSetBucketBalanceRisk: ToolRiskAssessor = (args, ctx) => {
  const monetary = assessMonetaryRisk("set_bucket_balance")(args, ctx);
  if (monetary.requiresApproval) return monetary;
  return {
    requiresApproval: true,
    reasons: ["Directly overwrites bucket balance without a transaction entry"],
  };
};

/**
 * Single authoritative registry for all chat tools.
 * Drives toolset construction, read/write checks, cache invalidation,
 * plan impact tracking, and approval policy evaluation.
 */
export const TOOL_REGISTRY: Record<string, ToolSpec> = {
  // ---- Analysis (read-only) ----
  get_spending_breakdown: {
    declaration: TOOL_DECLARATIONS.get_spending_breakdown as any,
    group: "analysis",
    access: "read",
    approvalPolicy: "never",
  },
  analyze_finances: {
    declaration: TOOL_DECLARATIONS.analyze_finances as any,
    group: "analysis",
    access: "read",
    approvalPolicy: "never",
  },
  get_projection_summary: {
    declaration: TOOL_DECLARATIONS.get_projection_summary as any,
    group: "analysis",
    access: "read",
    approvalPolicy: "never",
  },
  simulate_plan: {
    declaration: TOOL_DECLARATIONS.simulate_plan as any,
    group: "analysis",
    access: "read",
    approvalPolicy: "never",
  },
  sum_plan: {
    declaration: TOOL_DECLARATIONS.sum_plan as any,
    group: "analysis",
    access: "read",
    approvalPolicy: "never",
  },
  get_person_summary: {
    declaration: TOOL_DECLARATIONS.get_person_summary as any,
    group: "analysis",
    access: "read",
    approvalPolicy: "never",
  },

  // ---- Transaction & Person operations ----
  log_transaction: {
    declaration: TOOL_DECLARATIONS.log_transaction as any,
    group: "transaction_op",
    access: "write",
    approvalPolicy: "conditional",
    assessRisk: assessMonetaryRisk("log_transaction"),
  },
  update_transaction: {
    declaration: TOOL_DECLARATIONS.update_transaction as any,
    group: "transaction_op",
    access: "write",
    approvalPolicy: "conditional",
    assessRisk: assessUpdateTransactionRisk,
  },
  delete_transaction: {
    declaration: TOOL_DECLARATIONS.delete_transaction as any,
    group: "transaction_op",
    access: "destructive",
    approvalPolicy: "always",
  },
  undo_delete_transaction: {
    declaration: TOOL_DECLARATIONS.undo_delete_transaction as any,
    group: "transaction_op",
    access: "write",
    approvalPolicy: "never",
  },
  tag_transactions: {
    declaration: TOOL_DECLARATIONS.tag_transactions as any,
    group: "transaction_op",
    access: "write",
    approvalPolicy: "conditional",
    assessRisk: assessTagTransactionsRisk,
  },
  record_person_transfer: {
    declaration: TOOL_DECLARATIONS.record_person_transfer as any,
    group: "transaction_op",
    access: "write",
    approvalPolicy: "conditional",
    assessRisk: assessMonetaryRisk("record_person_transfer"),
  },
  record_repayment: {
    declaration: TOOL_DECLARATIONS.record_repayment as any,
    group: "transaction_op",
    access: "write",
    approvalPolicy: "conditional",
    assessRisk: assessMonetaryRisk("record_repayment"),
  },

  // ---- Plan, Budget, Goal & Bucket operations ----
  set_category_budget: {
    declaration: TOOL_DECLARATIONS.set_category_budget as any,
    group: "plan_op",
    access: "write",
    approvalPolicy: "conditional",
    affectsPlanImpact: true,
    invalidatesUserCache: true,
  },
  set_budget: {
    declaration: TOOL_DECLARATIONS.set_budget as any,
    group: "plan_op",
    access: "write",
    approvalPolicy: "conditional",
    invalidatesUserCache: true,
  },
  delete_budget: {
    declaration: TOOL_DECLARATIONS.delete_budget as any,
    group: "plan_op",
    access: "destructive",
    approvalPolicy: "always",
    invalidatesUserCache: true,
  },
  set_assumption: {
    declaration: TOOL_DECLARATIONS.set_assumption as any,
    group: "plan_op",
    access: "write",
    approvalPolicy: "conditional",
    affectsPlanImpact: true,
    invalidatesUserCache: true,
  },
  remove_assumption: {
    declaration: TOOL_DECLARATIONS.remove_assumption as any,
    group: "plan_op",
    access: "destructive",
    approvalPolicy: "always",
    affectsPlanImpact: true,
    invalidatesUserCache: true,
  },
  set_escalation_rule: {
    declaration: TOOL_DECLARATIONS.set_escalation_rule as any,
    group: "plan_op",
    access: "write",
    approvalPolicy: "conditional",
    affectsPlanImpact: true,
    invalidatesUserCache: true,
  },
  remove_escalation_rule: {
    declaration: TOOL_DECLARATIONS.remove_escalation_rule as any,
    group: "plan_op",
    access: "destructive",
    approvalPolicy: "always",
    affectsPlanImpact: true,
    invalidatesUserCache: true,
  },
  set_adjustment: {
    declaration: TOOL_DECLARATIONS.set_adjustment as any,
    group: "plan_op",
    access: "write",
    approvalPolicy: "conditional",
    affectsPlanImpact: true,
    invalidatesUserCache: true,
  },
  remove_adjustment: {
    declaration: TOOL_DECLARATIONS.remove_adjustment as any,
    group: "plan_op",
    access: "destructive",
    approvalPolicy: "always",
    affectsPlanImpact: true,
    invalidatesUserCache: true,
  },
  set_goal: {
    declaration: TOOL_DECLARATIONS.set_goal as any,
    group: "plan_op",
    access: "write",
    approvalPolicy: "conditional",
    affectsPlanImpact: true,
    invalidatesUserCache: true,
  },
  remove_goal: {
    declaration: TOOL_DECLARATIONS.remove_goal as any,
    group: "plan_op",
    access: "destructive",
    approvalPolicy: "always",
    affectsPlanImpact: true,
    invalidatesUserCache: true,
  },
  create_bucket: {
    declaration: TOOL_DECLARATIONS.create_bucket as any,
    group: "plan_op",
    access: "write",
    approvalPolicy: "conditional",
    affectsPlanImpact: true,
    invalidatesUserCache: true,
  },
  delete_bucket: {
    declaration: TOOL_DECLARATIONS.delete_bucket as any,
    group: "plan_op",
    access: "destructive",
    approvalPolicy: "always",
    affectsPlanImpact: true,
    invalidatesUserCache: true,
  },
  contribute_to_bucket: {
    declaration: TOOL_DECLARATIONS.contribute_to_bucket as any,
    group: "plan_op",
    access: "write",
    approvalPolicy: "conditional",
    affectsPlanImpact: true,
    invalidatesUserCache: true,
    assessRisk: assessMonetaryRisk("contribute_to_bucket"),
  },
  draw_from_bucket: {
    declaration: TOOL_DECLARATIONS.draw_from_bucket as any,
    group: "plan_op",
    access: "write",
    approvalPolicy: "conditional",
    affectsPlanImpact: true,
    invalidatesUserCache: true,
    assessRisk: assessMonetaryRisk("draw_from_bucket"),
  },
  set_bucket_balance: {
    declaration: TOOL_DECLARATIONS.set_bucket_balance as any,
    group: "plan_op",
    access: "write",
    approvalPolicy: "conditional",
    affectsPlanImpact: true,
    invalidatesUserCache: true,
    assessRisk: assessSetBucketBalanceRisk,
  },

  // ---- Metadata (Categories, Rules, Accounts, People) ----
  create_category: {
    declaration: TOOL_DECLARATIONS.create_category as any,
    group: "metadata_op",
    access: "write",
    approvalPolicy: "conditional",
    invalidatesUserCache: true,
    assessRisk: assessRuleOverwriteRisk,
  },
  rename_category: {
    declaration: TOOL_DECLARATIONS.rename_category as any,
    group: "metadata_op",
    access: "write",
    approvalPolicy: "conditional",
    invalidatesUserCache: true,
    assessRisk: assessRenameCategoryRisk,
  },
  delete_category: {
    declaration: TOOL_DECLARATIONS.delete_category as any,
    group: "metadata_op",
    access: "destructive",
    approvalPolicy: "always",
    invalidatesUserCache: true,
  },
  set_category_rule: {
    declaration: TOOL_DECLARATIONS.set_category_rule as any,
    group: "metadata_op",
    access: "write",
    approvalPolicy: "conditional",
    invalidatesUserCache: true,
    assessRisk: assessRuleOverwriteRisk,
  },
  delete_category_rule: {
    declaration: TOOL_DECLARATIONS.delete_category_rule as any,
    group: "metadata_op",
    access: "destructive",
    approvalPolicy: "always",
    invalidatesUserCache: true,
  },
  set_account: {
    declaration: TOOL_DECLARATIONS.set_account as any,
    group: "metadata_op",
    access: "write",
    approvalPolicy: "conditional",
    invalidatesUserCache: true,
  },
  remove_account: {
    declaration: TOOL_DECLARATIONS.remove_account as any,
    group: "metadata_op",
    access: "destructive",
    approvalPolicy: "always",
    invalidatesUserCache: true,
  },
  add_person: {
    declaration: TOOL_DECLARATIONS.add_person as any,
    group: "metadata_op",
    access: "write",
    approvalPolicy: "conditional",
    invalidatesUserCache: true,
  },
};

/**
 * Derive Gemini tool payload for the classified intents and access policy.
 * Always includes read-only analysis tools whenever any non-pure-chat intent is active
 * or when "analysis" is requested.
 */
export function buildToolset(
  intents: Intent[],
  accessPolicy: ToolAccessPolicy = "read_write"
): Array<{ functionDeclarations: any[] }> {
  const allowedGroups = new Set<string>();
  for (const intent of intents) {
    if (intent === "chat") continue;
    allowedGroups.add(intent);
  }
  // If any operational intent is present, also allow read-only analysis lookups.
  if (allowedGroups.size > 0) {
    allowedGroups.add("analysis");
  } else {
    return [];
  }

  const declarations: any[] = [];
  for (const spec of Object.values(TOOL_REGISTRY)) {
    if (!allowedGroups.has(spec.group)) continue;
    if (accessPolicy === "read_only" && spec.access !== "read") continue;
    declarations.push(spec.declaration);
  }
  return declarations.length > 0 ? [{ functionDeclarations: declarations }] : [];
}

export function isReadOnlyTool(toolName?: string): boolean {
  if (!toolName) return false;
  return TOOL_REGISTRY[toolName]?.access === "read";
}

export function getPlanImpactTools(): Set<string> {
  return new Set(
    Object.entries(TOOL_REGISTRY)
      .filter(([, spec]) => spec.affectsPlanImpact)
      .map(([name]) => name)
  );
}

export function getCacheInvalidationTools(): Set<string> {
  return new Set(
    Object.entries(TOOL_REGISTRY)
      .filter(([, spec]) => spec.invalidatesUserCache)
      .map(([name]) => name)
  );
}

/**
 * Without arguments: returns all tools statically marked as always requiring approval.
 * With calls + context: returns the subset of proposed calls that require approval.
 */
export function getApprovalRequiredTools(
  calls?: ChatFunctionCall[],
  context?: Omit<ApprovalContext, "mutatingCallCount">
): Set<string> {
  if (!calls) {
    return new Set(
      Object.entries(TOOL_REGISTRY)
        .filter(([, spec]) => spec.access === "destructive" || spec.approvalPolicy === "always")
        .map(([name]) => name)
    );
  }
  const evaluation = evaluateBatchApproval(calls, context ?? { amountThresholdPKR: DEFAULT_MONETARY_THRESHOLD_PKR });
  return new Set(
    evaluation.perCall
      .filter((entry) => entry.assessment.requiresApproval)
      .map((entry) => entry.call.name)
  );
}

export function evaluateToolApproval(
  toolName: string,
  args: Record<string, any>,
  context: ApprovalContext
): RiskAssessment {
  const spec = TOOL_REGISTRY[toolName];
  if (!spec) {
    return { requiresApproval: true, reasons: [`Unknown tool "${toolName}"`] };
  }
  if (spec.access === "read" || spec.approvalPolicy === "never") {
    return { requiresApproval: false, reasons: [] };
  }

  const reasons: string[] = [];
  if (spec.access === "destructive" || spec.approvalPolicy === "always") {
    reasons.push(`Destructive action (${toolName})`);
  }
  if (context.mutatingCallCount >= 3) {
    reasons.push(`Bulk batch (${context.mutatingCallCount} mutating operations)`);
  }
  if (spec.assessRisk) {
    const toolRisk = spec.assessRisk(args, context);
    if (toolRisk.requiresApproval) {
      reasons.push(...toolRisk.reasons);
    }
  }
  if (
    spec.affectsPlanImpact &&
    (context.simulatedImpactVerdict === "worse" || context.simulatedImpactVerdict === "mixed")
  ) {
    reasons.push(`Plan impact verdict is "${context.simulatedImpactVerdict}"`);
  }

  return { requiresApproval: reasons.length > 0, reasons };
}

export function evaluateBatchApproval(
  calls: ChatFunctionCall[],
  baseContext: Omit<ApprovalContext, "mutatingCallCount"> = {
    amountThresholdPKR: DEFAULT_MONETARY_THRESHOLD_PKR,
  }
): BatchApprovalEvaluation {
  const mutatingCalls = calls.filter((c) => !isReadOnlyTool(c.name));
  const ctx: ApprovalContext = {
    ...baseContext,
    mutatingCallCount: mutatingCalls.length,
  };

  const perCall = calls.map((call) => ({
    call,
    assessment: evaluateToolApproval(call.name, call.args ?? {}, ctx),
  }));

  const reasons = Array.from(
    new Set(perCall.flatMap((entry) => entry.assessment.reasons))
  );

  return {
    requiresBatchApproval: perCall.some((entry) => entry.assessment.requiresApproval),
    perCall,
    reasons,
  };
}
