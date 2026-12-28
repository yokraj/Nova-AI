export interface ExecutionRequest {
  executionId: string;
  commandId: string;
  capability: string; // e.g. "APPLICATION_CONTROL"
  action: string;     // e.g. "OPEN_APPLICATION"
  target: string;     // e.g. "VS Code"
  parameters?: Record<string, any>;
  requestedBy: string; // e.g. "user" | "agent-architect"
  workspace: string;
  riskLevel: 'SAFE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  policy: 'ALLOW' | 'ALLOW_WITH_APPROVAL' | 'DENY';
  permissions: string[];
  /** Transient authenticated Native Bridge session token; never persist or log. */
  sessionToken?: string;
  /** Transient single-use ServerApprovalManager approval token; never persist or log. */
  approvalToken?: string;
  /** Transient cancellation signal; never serialize, persist, or log. */
  signal?: AbortSignal;
  timestamp: string;
}
