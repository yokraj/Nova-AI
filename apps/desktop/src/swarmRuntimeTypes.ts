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
  handoffs?: Array<{
    sourceTaskId: string;
    targetTaskId: string;
    fromAgentId: string;
    toAgentId: string;
    verified: boolean;
  }>;
  trace?: Array<{
    sequence: number;
    eventId: string;
    runId: string;
    taskId?: string;
    agentId?: string;
    eventType: string;
    timestamp: string;
    status: string;
    message: string;
    metadata?: Record<string, unknown>;
  }>;
  executionWaves?: string[][];
  durationSeconds?: number;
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
      onTraceEvent?: (event: {
        sequence: number;
        eventId: string;
        runId: string;
        taskId?: string;
        agentId?: string;
        eventType: string;
        timestamp: string;
        status: string;
        message: string;
        metadata?: Record<string, unknown>;
      }) => void;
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
  NativeBridgeClient: new (baseUrl?: string) => {
    executeNative(request: {
      requestId: string;
      userId: string;
      capability: string;
      action: string;
      target: Record<string, unknown>;
      parameters: Record<string, unknown>;
      authorization: {
        userId: string;
        sessionToken: string;
        approvalToken: string;
        approvedBy: string;
      };
    }): Promise<{
      status: string;
      message?: string;
      resultData?: Record<string, unknown>;
      errorReason?: string;
      durationSeconds?: number;
    }>;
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
  SwarmAgentSelector?: new () => {
    getAvailableRoster(): Array<{
      agentId: string;
      name: string;
      domain: string;
      capabilities: string[];
      tools: string[];
      workload: number;
      isAvailable: boolean;
    }>;
  };
}
