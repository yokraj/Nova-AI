export interface SwarmApprovalRequest {
  taskId: string;
  title: string;
  toolName: string;
  toolArguments: Record<string, unknown>;
  reason: string;
  agentId: string;
  agentName: string;
}

export interface SwarmApprovalDecision {
  approved: boolean;
  reason?: string;
}

export interface SwarmResult {
  swarmId: string;
  missionId: string;
  goal: string;
  success: boolean;
  status: string;
  readinessPercentage: number;
  summary: string;
  eventHistory: Array<{
    eventId: string;
    status: string;
    message: string;
    taskId?: string;
    agentId?: string;
  }>;
}

export interface SwarmRuntimeModule {
  SwarmOrchestrator: new (
    sessionTokenProvider?: () => string | undefined,
    approvalTokenProvider?: (ctx: {
      userId: string;
      capability: string;
      action: string;
      target: Record<string, unknown>;
      parameters: Record<string, unknown>;
    }) => string | undefined,
    options?: {
      approvalHandler?: (req: SwarmApprovalRequest) => Promise<SwarmApprovalDecision>;
      approvalTimeoutMs?: number;
      maxTaskRetries?: number;
      memoryBridge?: unknown;
    }
  ) => {
    executeSwarmGoal(goal: string): Promise<SwarmResult>;
    cancelSwarm(): void;
  };
  NativeBridgeServer: new (options?: {
    approvalSecret?: string;
    sessionSecret?: string;
    backendUrl?: string;
  }) => {
    start(port?: number): Promise<boolean>;
    stop(): Promise<void>;
    getSessionSecret(): string;
  };
  SwarmMemoryBridge: new (options?: {
    baseUrl?: string;
    limit?: number;
    maxTextLength?: number;
    timeoutMs?: number;
    fetchFn?: typeof fetch;
  }) => {
    searchReadOnly(
      query: string,
      signal?: AbortSignal
    ): Promise<{ ok: boolean; items: unknown[]; error?: string }>;
  };
  computeNativeBridgeArgsHash(
    capability: string,
    action: string,
    target: Record<string, unknown>,
    parameters: Record<string, unknown>
  ): string;
}
