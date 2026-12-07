import type { FunctionDeclaration } from "@google/genai";

export type Intent =
  | "chat"
  | "analysis"
  | "transaction_op"
  | "plan_op"
  | "metadata_op";

export type DataDomain =
  | "transactions"
  | "budgets"
  | "plan"
  | "buckets"
  | "goals"
  | "projections"
  | "accounts"
  | "people"
  | "categories"
  | "alerts";

export type ScopeKind =
  | "current_month"
  | "last_month"
  | "last_30_days"
  | "month"
  | "date_range"
  | "recent_only";

export type ScopeSpec = {
  kind: ScopeKind;
  month?: string; // YYYY-MM when kind === "month"
  from?: string;  // YYYY-MM-DD when kind === "date_range"
  to?: string;    // YYYY-MM-DD when kind === "date_range"
};

export type ResolvedScopeWindow = {
  kind: ScopeKind;
  month: string;       // YYYY-MM-01
  from: string;        // YYYY-MM-DD inclusive
  toExclusive: string; // YYYY-MM-DD exclusive
  label: string;
};

export type RoutePlan = {
  intents: Intent[];
  requiredData: DataDomain[];
  scope: ScopeSpec;
  requiresClarification: boolean;
  clarificationQuestion?: string;
  confidence: number;
};

export type ToolAccess = "read" | "write" | "destructive";
export type ToolGroup = "analysis" | "transaction_op" | "plan_op" | "metadata_op";
export type ApprovalPolicy = "never" | "always" | "conditional";
export type ToolAccessPolicy = "read_only" | "read_write";

export type RiskAssessment = {
  requiresApproval: boolean;
  reasons: string[];
};

export type ApprovalContext = {
  mutatingCallCount: number;
  amountThresholdPKR: number;
  simulatedImpactVerdict?: "better" | "worse" | "mixed" | "about the same";
};

export type ToolRiskAssessor = (
  args: Record<string, any>,
  context: ApprovalContext
) => RiskAssessment;

export type ToolSpec = {
  declaration: FunctionDeclaration;
  group: ToolGroup;
  access: ToolAccess;
  approvalPolicy: ApprovalPolicy;
  affectsPlanImpact?: boolean;
  invalidatesUserCache?: boolean;
  assessRisk?: ToolRiskAssessor;
};

export type ChatFunctionCall = {
  name: string;
  args?: Record<string, any>;
  callId?: string;
};

export type ChatToolOutcome =
  | { callId: string; name: string; status: "success"; result: unknown }
  | { callId: string; name: string; status: "failed" | "skipped" | "rejected"; reason: string };

export type BatchApprovalEvaluation = {
  requiresBatchApproval: boolean;
  perCall: Array<{
    call: ChatFunctionCall;
    assessment: RiskAssessment;
  }>;
  reasons: string[];
};
