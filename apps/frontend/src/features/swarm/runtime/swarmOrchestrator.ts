import { SwarmExecutionPlan, SwarmStatus, SwarmEvent, SwarmResult } from '../types/swarm';
import { SwarmAgentSelector } from '../planner/swarmAgentSelector';
import { SwarmTaskDecomposer } from '../planner/swarmTaskDecomposer';
import { SwarmScheduler } from '../scheduler/swarmScheduler';
import { SwarmCommunicator } from '../coordination/swarmCommunicator';
import { SwarmConflictResolver } from '../coordination/swarmConflictResolver';
import { SwarmContextStore } from '../context/swarmContextStore';
import { SwarmRecoveryManager } from '../recovery/swarmRecoveryManager';
import { SwarmSynthesizer } from '../synthesis/swarmSynthesizer';
import { ApprovalTokenProvider, ToolExecutor } from '../../ai-runtime/tool-router/toolExecutor';
import { ToolPermissionGuard } from '../../ai-runtime/security/toolPermissionGuard';
import { ExecutionBudget } from '../../ai-runtime/security/executionBudget';

export interface SwarmApprovalRequest {
  taskId: string;
  title: string;
  toolName: string;
  toolArguments: Record<string, any>;
  reason: string;
  agentId: string;
  agentName: string;
}

export interface SwarmApprovalDecision {
  approved: boolean;
  reason?: string;
}

export type SwarmApprovalHandler = (
  request: SwarmApprovalRequest
) => Promise<SwarmApprovalDecision>;

export type SwarmRecoveryDecision =
  | 'SKIP_COMPLETED'
  | 'ELIGIBLE_READ_ONLY'
  | 'MANUAL_REVIEW_REQUIRED'
  | 'BLOCKED';

export interface SwarmRecoveryPolicy {
  decisions: Record<string, SwarmRecoveryDecision>;
  acquireClaim?: (taskId: string, decision: SwarmRecoveryDecision) => boolean | Promise<boolean>;
  releaseClaim?: (
    taskId: string,
    status: 'COMPLETED' | 'FAILED' | 'MANUAL_REVIEW_REQUIRED' | 'CANCELLED'
  ) => void | Promise<void>;
}

export interface SwarmOrchestratorOptions {
  approvalHandler?: SwarmApprovalHandler;
  approvalTimeoutMs?: number;
  taskTimeoutMs?: number;
  maxConcurrency?: number;
  maxTaskRetries?: number;
  useLocalLlmPlanner?: boolean;
  allowDeterministicFallback?: boolean;
  llmPlanner?: SwarmLlmPlanner;
  memoryBridge?: SwarmMemoryBridge;
  persistVerifiedOutcomes?: boolean;
  project?: string;
  onTraceEvent?: (event: SwarmTraceEvent) => void;
  recoveryPolicy?: SwarmRecoveryPolicy;
}

import {
  getSwarmToolRiskLevel,
  SWARM_TOOL_RISK_POLICY,
  validateSwarmPlan,
} from '../planner/swarmPlanValidator';
import { SwarmLlmPlanner } from '../planner/swarmLlmPlanner';
import { verifySwarmTaskResult } from '../verification/swarmResultVerifier';
import { SwarmMemoryBridge } from '../context/swarmMemoryBridge';
import { SwarmTraceCollector, SwarmTraceEvent } from '../observability/swarmTrace';

export { getSwarmToolRiskLevel, SWARM_TOOL_RISK_POLICY };

const DEFAULT_MAX_TASK_RETRIES = 2;
const DEFAULT_APPROVAL_TIMEOUT_MS = 60_000;
const DEFAULT_TASK_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_CONCURRENCY = 4;
const MAX_ALLOWED_CONCURRENCY = 10;

export class SwarmOrchestrator {
  private agentSelector = new SwarmAgentSelector();
  private decomposer = new SwarmTaskDecomposer();
  private scheduler = new SwarmScheduler();
  private communicator = new SwarmCommunicator();
  private conflictResolver = new SwarmConflictResolver();
  private recoveryManager = new SwarmRecoveryManager();
  private synthesizer = new SwarmSynthesizer();

  private toolExecutor: ToolExecutor;
  private permissionGuard = new ToolPermissionGuard();
  private budget = new ExecutionBudget({ maxSteps: 30 });
  private approvalHandler?: SwarmApprovalHandler;
  private approvalTimeoutMs: number;
  private taskTimeoutMs: number;
  private maxConcurrency: number;
  private maxTaskRetries: number;
  private useLocalLlmPlanner: boolean;
  private allowDeterministicFallback?: boolean;
  private llmPlanner: SwarmLlmPlanner;
  private memoryBridge?: SwarmMemoryBridge;
  private persistVerifiedOutcomes: boolean;
  private project?: string;
  private onTraceEvent?: (event: SwarmTraceEvent) => void;
  private recoveryPolicy?: SwarmRecoveryPolicy;

  private events: SwarmEvent[] = [];
  private isCancelled = false;
  private runAbortController: AbortController | null = null;
  private activeTaskControllers = new Map<string, AbortController>();
  private traceCollector: SwarmTraceCollector | null = null;

  constructor(
    sessionTokenProvider?: () => string | undefined,
    approvalTokenProvider?: ApprovalTokenProvider,
    options?: SwarmOrchestratorOptions
  ) {
    this.toolExecutor = new ToolExecutor(sessionTokenProvider, approvalTokenProvider);
    this.approvalHandler = options?.approvalHandler;
    this.approvalTimeoutMs = options?.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
    this.taskTimeoutMs = Math.max(10, options?.taskTimeoutMs ?? DEFAULT_TASK_TIMEOUT_MS);
    this.maxConcurrency = Math.min(
      Math.max(1, Math.floor(options?.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY)),
      MAX_ALLOWED_CONCURRENCY
    );
    this.maxTaskRetries = options?.maxTaskRetries ?? DEFAULT_MAX_TASK_RETRIES;
    this.useLocalLlmPlanner = options?.useLocalLlmPlanner ?? false;
    this.allowDeterministicFallback = options?.allowDeterministicFallback;
    this.llmPlanner = options?.llmPlanner ?? new SwarmLlmPlanner();
    this.memoryBridge = options?.memoryBridge;
    this.persistVerifiedOutcomes = options?.persistVerifiedOutcomes ?? false;
    this.project = options?.project;
    this.onTraceEvent = options?.onTraceEvent;
    this.recoveryPolicy = options?.recoveryPolicy;
  }

  cancelSwarm(): void {
    if (this.isCancelled) return; // Idempotent repeated cancellation
    this.isCancelled = true;
    this.runAbortController?.abort();
    for (const ctrl of this.activeTaskControllers.values()) {
      ctrl.abort();
    }
    this.recordEvent('CANCELLED', 'Swarm execution cancelled by operator.');
  }

  private recordEvent(status: SwarmStatus, message: string, taskId?: string, agentId?: string) {
    this.events.push({
      eventId: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      timestamp: new Date().toISOString(),
      swarmId: 'swarm-current',
      status,
      message,
      taskId,
      agentId,
    });
  }

  async executeSwarmGoal(goal: string): Promise<SwarmResult> {
    const startedAt = Date.now();
    this.events = [];
    this.communicator.reset();
    this.isCancelled = false;
    this.runAbortController = new AbortController();
    this.activeTaskControllers.clear();
    const missionId = `mission-${Date.now()}`;
    const swarmId = `swarm-${Date.now()}`;
    this.traceCollector = new SwarmTraceCollector(swarmId, undefined, this.onTraceEvent);
    const trace = this.traceCollector;
    trace.record({
      eventType: 'RUN_CREATED',
      status: 'PLANNING',
      message: `Swarm run created for goal: "${goal}"`,
    });

    this.recordEvent('PLANNING', `Initiating Multi-Agent Swarm Collaboration for goal: "${goal}"`);

    let memoryReferences: Awaited<ReturnType<SwarmMemoryBridge['searchReadOnly']>>['items'] = [];
    if (this.memoryBridge) {
      const mem = await this.memoryBridge.searchReadOnly(goal);
      const sourceIds = mem.ok ? mem.items.map((m) => m.id) : [];
      trace.record({
        eventType: 'MEMORY_RETRIEVED',
        status: mem.ok ? 'INFO' : 'PLANNING',
        message: mem.ok
          ? `Retrieved ${mem.items.length} untrusted memory reference(s).`
          : `Memory retrieval skipped (${mem.error || 'UNKNOWN'}).`,
        metadata: {
          ok: mem.ok,
          count: mem.ok ? mem.items.length : 0,
          sourceIds,
          ...(mem.statusCode !== undefined ? { statusCode: mem.statusCode } : {}),
          ...(mem.error ? { error: mem.error } : {}),
        },
      });
      if (mem.ok && mem.items.length > 0) {
        memoryReferences = mem.items;
        this.recordEvent(
          'PLANNING',
          `Retrieved ${mem.items.length} read-only untrusted memory reference(s).`
        );
      }
    }

    // Step 1 & 2: Agent Selection & Task Decomposition (Dynamic LLM vs Deterministic)
    let agents: ReturnType<SwarmAgentSelector['selectAgentsForGoal']>;
    let tasks: ReturnType<SwarmTaskDecomposer['decomposeGoal']>['tasks'];
    let dependencies: ReturnType<SwarmTaskDecomposer['decomposeGoal']>['dependencies'];
    const planStartedAt = Date.now();
    let planningMode: 'llm' | 'deterministic_fallback' | 'deterministic' = this.useLocalLlmPlanner
      ? 'llm'
      : 'deterministic';
    let fallbackReason: string | undefined;

    if (this.useLocalLlmPlanner) {
      const fullRoster = this.agentSelector.getAvailableRoster();
      const planned = await this.llmPlanner.planGoal(goal, fullRoster, {
        allowDeterministicFallback: this.allowDeterministicFallback,
        memoryReferences,
        signal: this.runAbortController.signal,
      });
      const planDurationMs = Date.now() - planStartedAt;
      if (this.isCancelled || this.runAbortController.signal.aborted || planned.error === 'PLANNING_CANCELLED') {
        trace.record({
          eventType: 'RUN_CANCELLED',
          status: 'CANCELLED',
          message: 'Swarm run cancelled during planning.',
          metadata: { planningMode: 'llm', durationMs: planDurationMs, reason: 'PLANNING_CANCELLED' },
        });
        this.recordEvent('CANCELLED', 'Swarm run cancelled during planning.');
        const contextStore = new SwarmContextStore(missionId, goal);
        if (memoryReferences.length > 0) {
          contextStore.setUntrustedMemoryReferences(memoryReferences);
        }
        const cancelRes = this.synthesizer.synthesizeSwarmResult(
          swarmId,
          missionId,
          goal,
          [],
          contextStore.getContext(),
          this.events,
          this.communicator.getMessages(),
          (Date.now() - startedAt) / 1000,
          'CANCELLED'
        );
        return { ...cancelRes, handoffs: this.communicator.getHandoffs(), trace: trace.getEvents(), executionWaves: [] };
      }
      if (!planned.ok) {
        this.recordEvent('FAILED', `LLM planning failed: ${planned.error || 'UNKNOWN'}`);
        trace.record({
          eventType: 'RUN_FAILED',
          status: 'FAILED',
          message: `Swarm planning failed: ${planned.error || 'UNKNOWN'}.`,
          metadata: {
            planningMode: 'llm',
            durationMs: planDurationMs,
            ...(planned.attempts !== undefined ? { attempts: planned.attempts } : {}),
            ...(planned.validationErrors ? { validationErrors: planned.validationErrors } : {}),
            error: planned.error || 'UNKNOWN',
          },
        });
        const contextStore = new SwarmContextStore(missionId, goal);
        if (memoryReferences.length > 0) {
          contextStore.setUntrustedMemoryReferences(memoryReferences);
        }
        const failRes = this.synthesizer.synthesizeSwarmResult(
          swarmId,
          missionId,
          goal,
          [],
          contextStore.getContext(),
          this.events,
          this.communicator.getMessages(),
          (Date.now() - startedAt) / 1000,
          'FAILED'
        );
        return { ...failRes, handoffs: this.communicator.getHandoffs(), trace: trace.getEvents(), executionWaves: [] };
      }
      if (planned.planningMode === 'DETERMINISTIC_FALLBACK') {
        planningMode = 'deterministic_fallback';
        fallbackReason = String(planned.fallbackReason || 'LLM_PLANNING_FAILED').slice(0, 120);
        trace.record({
          eventType: 'PLAN_FALLBACK',
          status: 'PLANNING',
          message: `Fell back to deterministic planner (${fallbackReason}).`,
          metadata: { planningMode, durationMs: planDurationMs, fallbackReason },
        });
      }
      tasks = planned.tasks;
      dependencies = planned.dependencies;
      agents = this.agentSelector.resolveAgentsByIds(tasks.map((t) => t.assignedAgentId));
      this.recordEvent(
        'PLANNING',
        planned.planningMode === 'LLM'
          ? `Dynamically selected ${agents.length} agent(s) and planned ${tasks.length} task(s) via local LLM (${planned.modelUsed}).`
          : `Fell back to deterministic planner (${fallbackReason}): ${agents.length} agent(s), ${tasks.length} task(s).`
      );
    } else {
      agents = this.agentSelector.selectAgentsForGoal(goal);
      this.recordEvent('PLANNING', `Selected ${agents.length} specialized agents: ${agents.map((a) => a.name).join(', ')}`);
      const det = this.decomposer.decomposeGoal(goal, agents);
      tasks = det.tasks;
      dependencies = det.dependencies;
      this.recordEvent('PLANNING', `Decomposed goal into ${tasks.length} atomic DAG tasks.`);
    }

    // Step 2.5: Strict Plan Schema, Agent Capability & DAG Validation (fail closed)
    const validation = validateSwarmPlan(
      { tasks, dependencies },
      agents.map((a) => a.agentId),
      { agents, enforceAgentCapabilities: true }
    );
    if (!validation.valid) {
      const details = validation.errors.map((e) => `${e.code}${e.taskId ? ` (${e.taskId})` : ''}: ${e.message}`).join('; ');
      trace.record({
        eventType: 'PLAN_INVALID',
        status: 'FAILED',
        message: `Plan validation failed: ${details}`,
        metadata: { errors: validation.errors.map((e) => e.code) },
      });
      trace.record({
        eventType: 'RUN_FAILED',
        status: 'FAILED',
        message: 'Swarm run aborted due to invalid plan.',
      });
      this.recordEvent('FAILED', `Plan validation failed (PLAN_VALIDATION_FAILED): ${details}`);
      for (const t of tasks) {
        t.state = 'CANCELLED';
        t.errorReason = 'PLAN_VALIDATION_FAILED';
      }
      const contextStore = new SwarmContextStore(missionId, goal);
    if (memoryReferences.length > 0) {
      contextStore.setUntrustedMemoryReferences(memoryReferences);
    }
      const invalidRes = this.synthesizer.synthesizeSwarmResult(
        swarmId,
        missionId,
        goal,
        tasks,
        contextStore.getContext(),
        this.events,
        this.communicator.getMessages(),
        (Date.now() - startedAt) / 1000
      );
      return {
        ...invalidRes,
        handoffs: this.communicator.getHandoffs(),
        trace: trace.getEvents(),
        executionWaves: [],
      };
    }

    trace.record({
      eventType: 'PLAN_VALIDATED',
      status: 'PLANNING',
      message: `Plan validated: ${tasks.length} task(s) across ${validation.executionWaves.length} execution wave(s) (mode=${planningMode}).`,
      metadata: {
        planningMode,
        ...(fallbackReason ? { fallbackReason } : {}),
        durationMs: Date.now() - planStartedAt,
        taskCount: tasks.length,
        waveCount: validation.executionWaves.length,
        executionWaves: validation.executionWaves,
      },
    });
    for (const task of tasks) {
      trace.record({
        eventType: 'AGENT_ASSIGNED',
        status: 'PLANNING',
        taskId: task.taskId,
        agentId: task.assignedAgentId,
        message: `Assigned "${task.title}" to ${task.assignedAgentName}.`,
        metadata: { toolName: task.toolName, dependencies: task.dependencies },
      });
    }
    const waveByTaskId = new Map<string, number>();
    validation.executionWaves.forEach((wave, idx) => {
      for (const id of wave) waveByTaskId.set(id, idx + 1);
    });

    const contextStore = new SwarmContextStore(missionId, goal);
    if (memoryReferences.length > 0) {
      contextStore.setUntrustedMemoryReferences(memoryReferences);
    }
    const taskRetries = new Map<string, number>();
    const agentById = new Map(agents.map((a) => [a.agentId, a]));
    const taskById = new Map(tasks.map((task) => [task.taskId, task]));
    const activeTaskOwners = new Map<string, string>();
    const completedTaskIds = new Set<string>();

    // Initial Plan State
    const plan: SwarmExecutionPlan = {
      swarmId,
      missionId,
      goal,
      status: 'RUNNING',
      priority: 'NORMAL',
      agents,
      tasks,
      dependencies,
      context: contextStore.getContext(),
      progress: 0,
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
    };
    trace.record({
      eventType: 'RUN_STARTED',
      status: 'RUNNING',
      message: `Swarm run started with maxConcurrency=${this.maxConcurrency}.`,
      metadata: { maxConcurrency: this.maxConcurrency, taskTimeoutMs: this.taskTimeoutMs },
    });

    // Step 3: Execution Loop via Parallel / Dependency Scheduler
    while (!this.scheduler.isSwarmComplete(plan.tasks)) {
      if (this.isCancelled) {
        for (const t of plan.tasks) {
          if (t.state !== 'COMPLETED' && t.state !== 'FAILED' && t.state !== 'CANCELLED') {
            t.state = 'CANCELLED';
            t.errorReason = 'RUN_CANCELLED';
          }
        }
        const cancelledRes = this.synthesizer.synthesizeSwarmResult(
          plan.swarmId,
          missionId,
          goal,
          plan.tasks,
          contextStore.getContext(),
          this.events,
          this.communicator.getMessages(),
          (Date.now() - startedAt) / 1000,
          'CANCELLED'
        );
        return { ...cancelledRes, handoffs: this.communicator.getHandoffs() };
      }

      const readyTasks = this.scheduler
        .getReadyTasks(plan.tasks)
        .sort((a, b) => (a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0));

      if (readyTasks.length === 0) {
        // No ready tasks remaining while incomplete indicates blocked dependency failure
        for (const t of plan.tasks) {
          if (t.state !== 'COMPLETED' && t.state !== 'FAILED' && t.state !== 'CANCELLED') {
            t.state = 'FAILED';
            t.errorReason = 'HANDOFF_FAILED';
            trace.record({
              eventType: 'TASK_BLOCKED',
              status: 'FAILED',
              taskId: t.taskId,
              agentId: t.assignedAgentId,
              message: `Task "${t.title}" blocked (HANDOFF_FAILED): upstream dependency incomplete.`,
              metadata: { reason: 'HANDOFF_FAILED', wave: waveByTaskId.get(t.taskId) },
            });
            this.communicator.sendMessage(
              t.assignedAgentId,
              t.assignedAgentName,
              'AGENT_BLOCKED',
              `Task "${t.title}" blocked because one or more required upstream dependencies did not complete with verified output.`
            );
            this.recordEvent(
              'FAILED',
              `Task "${t.title}" blocked (HANDOFF_FAILED): upstream dependency incomplete.`,
              t.taskId,
              t.assignedAgentId
            );
          }
        }
        break;
      }

      // Execute ready tasks in bounded concurrent batches
      const runSingleTask = async (t: (typeof readyTasks)[number]) => {
        // Duplicate execution & conflicting task ownership guard
        if (completedTaskIds.has(t.taskId)) {
          return;
        }
        const existingOwner = activeTaskOwners.get(t.taskId);
        if (existingOwner) {
          if (existingOwner !== t.assignedAgentId) {
            t.state = 'FAILED';
            t.errorReason = 'TASK_OWNERSHIP_CONFLICT';
            const warning = `Ownership conflict for task "${t.taskId}": already owned by ${existingOwner}, attempted by ${t.assignedAgentId}.`;
            contextStore.addWarning(warning);
            this.communicator.sendMessage(t.assignedAgentId, t.assignedAgentName, 'AGENT_WARNING', warning, existingOwner);
            this.recordEvent('FAILED', warning, t.taskId, t.assignedAgentId);
          }
          return;
        }

        // Agent availability guard (fail closed — never fabricate capability)
        const assignedAgent = agentById.get(t.assignedAgentId);
        if (!assignedAgent || !assignedAgent.isAvailable) {
          t.state = 'FAILED';
          t.errorReason = 'AGENT_UNAVAILABLE';
          const reason = `Assigned agent "${t.assignedAgentId}" is unavailable for task "${t.title}".`;
          contextStore.addWarning(reason);
          this.communicator.sendMessage(t.assignedAgentId, t.assignedAgentName, 'AGENT_WARNING', reason);
          this.recordEvent('FAILED', reason, t.taskId, t.assignedAgentId);
          return;
        }

        // Dependency & verified handoff guard
        if (t.dependencies.length > 0) {
          for (const depId of t.dependencies) {
            const depTask = taskById.get(depId);
            if (!depTask || depTask.state !== 'COMPLETED' || !contextStore.hasVerifiedOutput(depId)) {
              t.state = 'FAILED';
              t.errorReason = 'HANDOFF_FAILED';
              const reason = `Upstream handoff failed for task "${t.title}": dependency "${depId}" has no verified output.`;
              contextStore.addWarning(reason);
              trace.record({
                eventType: 'TASK_BLOCKED',
                status: 'FAILED',
                taskId: t.taskId,
                agentId: t.assignedAgentId,
                message: reason,
                metadata: { blockedBy: depId, reason: 'HANDOFF_FAILED', wave: waveByTaskId.get(t.taskId) },
              });
              this.communicator.sendMessage(t.assignedAgentId, t.assignedAgentName, 'AGENT_BLOCKED', reason);
              this.recordEvent('FAILED', reason, t.taskId, t.assignedAgentId);
              return;
            }
          }
          for (const depId of t.dependencies) {
            const depTask = taskById.get(depId)!;
            const bounded = contextStore.getBoundedDependencyOutput(depId, 400, { verifiedOnly: true });
            if (bounded) {
              const handoff = this.communicator.sendHandoff({
                sourceTaskId: depId,
                targetTaskId: t.taskId,
                fromAgentId: depTask.assignedAgentId,
                fromAgentName: depTask.assignedAgentName,
                toAgentId: t.assignedAgentId,
                toAgentName: t.assignedAgentName,
                outputSummary: bounded.value,
                verified: true,
                truncated: bounded.truncated,
              });
              trace.record({
                eventType: 'AGENT_HANDOFF',
                status: 'INFO',
                taskId: t.taskId,
                agentId: t.assignedAgentId,
                message: `Verified handoff ${depId} -> ${t.taskId} (${depTask.assignedAgentId} -> ${t.assignedAgentId}).`,
                metadata: {
                  handoffId: handoff.handoffId,
                  sourceTaskId: depId,
                  fromAgentId: depTask.assignedAgentId,
                  verified: true,
                  truncated: bounded.truncated,
                },
              });
            }
          }
        }

        activeTaskOwners.set(t.taskId, t.assignedAgentId);
        let recoveryClaimAcquired = false;
        let recoveryClaimFinalStatus: 'COMPLETED' | 'FAILED' | 'MANUAL_REVIEW_REQUIRED' | 'CANCELLED' = 'FAILED';
        try {
        // V1.3.5.1: Enforce persisted recovery decision BEFORE any execution or approval bypass
        const recoveryDecision = this.recoveryPolicy?.decisions
          ? this.recoveryPolicy.decisions[t.taskId]
          : undefined;
        if (recoveryDecision === 'SKIP_COMPLETED') {
          t.state = 'COMPLETED';
          t.outputSummary = t.outputSummary || 'Skipped already-completed task during recovery.';
          completedTaskIds.add(t.taskId);
          contextStore.recordTaskOutput(t.taskId, t.outputSummary, { verified: true });
          trace.record({
            eventType: 'TASK_COMPLETED',
            status: 'COMPLETED',
            taskId: t.taskId,
            agentId: t.assignedAgentId,
            message: `Skipped already-completed task "${t.title}" (no replay).`,
            metadata: { recoveryDecision: 'SKIP_COMPLETED', replayed: false },
          });
          return;
        }
        if (recoveryDecision === 'BLOCKED') {
          t.state = 'FAILED';
          t.errorReason = 'RECOVERY_BLOCKED';
          trace.record({
            eventType: 'TASK_BLOCKED',
            status: 'FAILED',
            taskId: t.taskId,
            agentId: t.assignedAgentId,
            message: `Task "${t.title}" rejected by recovery policy (RECOVERY_BLOCKED).`,
            metadata: { recoveryDecision: 'BLOCKED', errorReason: 'RECOVERY_BLOCKED' },
          });
          this.recordEvent('FAILED', `Task "${t.title}" rejected by recovery policy (RECOVERY_BLOCKED).`, t.taskId, t.assignedAgentId);
          return;
        }
        if (
          recoveryDecision === 'ELIGIBLE_READ_ONLY' &&
          t.toolName &&
          getSwarmToolRiskLevel(t.toolName) !== 'LOW'
        ) {
          t.state = 'FAILED';
          t.errorReason = 'RECOVERY_NOT_READ_ONLY';
          trace.record({
            eventType: 'TASK_BLOCKED',
            status: 'FAILED',
            taskId: t.taskId,
            agentId: t.assignedAgentId,
            message: `Task "${t.title}" blocked: non-read-only tool cannot use ELIGIBLE_READ_ONLY recovery.`,
            metadata: { recoveryDecision, errorReason: 'RECOVERY_NOT_READ_ONLY' },
          });
          return;
        }
        if (recoveryDecision && this.recoveryPolicy?.acquireClaim) {
          let claimed = false;
          try {
            claimed = await this.recoveryPolicy.acquireClaim(t.taskId, recoveryDecision);
          } catch {
            claimed = false;
          }
          if (!claimed) {
            t.state = 'FAILED';
            t.errorReason = 'RECOVERY_CLAIM_DENIED';
            trace.record({
              eventType: 'TASK_BLOCKED',
              status: 'FAILED',
              taskId: t.taskId,
              agentId: t.assignedAgentId,
              message: `Task "${t.title}" blocked: could not acquire exclusive recovery claim.`,
              metadata: { recoveryDecision, errorReason: 'RECOVERY_CLAIM_DENIED' },
            });
            return;
          }
          recoveryClaimAcquired = true;
        }

        t.state = 'RUNNING';
        t.startedAt = new Date().toISOString();
        contextStore.buildTaskContext(t, 400, 1500, { verifiedOnly: true });
        trace.record({
          eventType: 'TASK_STARTED',
          status: 'RUNNING',
          taskId: t.taskId,
          agentId: t.assignedAgentId,
          message: `Started "${t.title}" (${t.assignedAgentName}).`,
          metadata: { wave: waveByTaskId.get(t.taskId), toolName: t.toolName, recoveryDecision },
        });
        this.recordEvent('RUNNING', `Agent "${t.assignedAgentName}" started task: ${t.title}`, t.taskId, t.assignedAgentId);

        // Tool Permission Check
        if (t.toolName) {
          const perm = this.permissionGuard.evaluateToolPermission({
            callId: `call-${t.taskId}`,
            toolName: t.toolName,
            arguments: t.toolArguments || {},
            riskLevel: getSwarmToolRiskLevel(t.toolName),
          });
          const requiresFreshApproval =
            perm.requiresApproval || recoveryDecision === 'MANUAL_REVIEW_REQUIRED';

          if (requiresFreshApproval) {
            t.state = 'AWAITING_APPROVAL';
            const approvalReason =
              recoveryDecision === 'MANUAL_REVIEW_REQUIRED'
                ? `Recovery requires fresh explicit approval for "${t.title}".`
                : perm.reason;
            trace.record({
              eventType: 'APPROVAL_REQUESTED',
              status: 'AWAITING_APPROVAL',
              taskId: t.taskId,
              agentId: t.assignedAgentId,
              message: `Approval requested for "${t.title}": ${approvalReason}`,
              metadata: { toolName: t.toolName, wave: waveByTaskId.get(t.taskId), recoveryDecision },
            });
            this.recordEvent('AWAITING_APPROVAL', `Task "${t.title}" requires user approval: ${approvalReason}`, t.taskId, t.assignedAgentId);
            this.communicator.sendMessage(t.assignedAgentId, t.assignedAgentName, 'AGENT_APPROVAL_REQUIRED', approvalReason);

            if (!this.approvalHandler) {
              t.state = recoveryDecision === 'MANUAL_REVIEW_REQUIRED' ? 'FAILED' : 'AWAITING_APPROVAL';
              t.errorReason =
                recoveryDecision === 'MANUAL_REVIEW_REQUIRED'
                  ? 'RECOVERY_MANUAL_REVIEW_REQUIRED'
                  : 'APPROVAL_REQUIRED';
              recoveryClaimFinalStatus =
                recoveryDecision === 'MANUAL_REVIEW_REQUIRED' ? 'MANUAL_REVIEW_REQUIRED' : 'FAILED';
              if (recoveryDecision === 'MANUAL_REVIEW_REQUIRED') {
                trace.record({
                  eventType: 'TASK_FAILED',
                  status: 'FAILED',
                  taskId: t.taskId,
                  agentId: t.assignedAgentId,
                  message: `Task "${t.title}" halted: fresh approval required for recovery.`,
                  metadata: { errorReason: 'RECOVERY_MANUAL_REVIEW_REQUIRED' },
                });
              }
              this.recordEvent(
                recoveryDecision === 'MANUAL_REVIEW_REQUIRED' ? 'FAILED' : 'AWAITING_APPROVAL',
                `Task "${t.title}" paused: explicit user approval handler is not connected.`,
                t.taskId,
                t.assignedAgentId
              );
              return;
            }

            let decision: SwarmApprovalDecision | null = null;
            try {
              const timeoutPromise = new Promise<SwarmApprovalDecision>((_, reject) => {
                const timer = setTimeout(() => reject(new Error('APPROVAL_TIMEOUT')), this.approvalTimeoutMs);
                if (typeof timer.unref === 'function') timer.unref();
              });
              decision = await Promise.race([
                this.approvalHandler({
                  taskId: t.taskId,
                  title: t.title,
                  toolName: t.toolName,
                  toolArguments: t.toolArguments || {},
                  reason: perm.reason,
                  agentId: t.assignedAgentId,
                  agentName: t.assignedAgentName,
                }),
                timeoutPromise,
              ]);
            } catch (err) {
              const msg = err instanceof Error ? err.message : 'APPROVAL_ERROR';
              t.state = 'FAILED';
              t.errorReason = msg === 'APPROVAL_TIMEOUT' ? 'APPROVAL_TIMEOUT' : 'APPROVAL_ERROR';
              trace.record({
                eventType: msg === 'APPROVAL_TIMEOUT' ? 'APPROVAL_TIMEOUT' : 'TASK_FAILED',
                status: 'FAILED',
                taskId: t.taskId,
                agentId: t.assignedAgentId,
                message: `Task "${t.title}" blocked (${t.errorReason}).`,
                metadata: { errorReason: t.errorReason },
              });
              this.recordEvent('FAILED', `Task "${t.title}" blocked (${t.errorReason}).`, t.taskId, t.assignedAgentId);
              return;
            }

            if (this.isCancelled || !decision || !decision.approved) {
              t.state = 'FAILED';
              t.errorReason = this.isCancelled ? 'APPROVAL_CANCELLED' : 'APPROVAL_REJECTED';
              trace.record({
                eventType: this.isCancelled ? 'TASK_CANCELLED' : 'APPROVAL_REJECTED',
                status: this.isCancelled ? 'CANCELLED' : 'FAILED',
                taskId: t.taskId,
                agentId: t.assignedAgentId,
                message: `Task "${t.title}" not executed (${t.errorReason}).`,
                metadata: { errorReason: t.errorReason },
              });
              this.recordEvent(
                'FAILED',
                `Task "${t.title}" not executed (${t.errorReason}${decision?.reason ? `: ${decision.reason}` : ''}).`,
                t.taskId,
                t.assignedAgentId
              );
              return;
            }
            trace.record({
              eventType: 'APPROVAL_APPROVED',
              status: 'INFO',
              taskId: t.taskId,
              agentId: t.assignedAgentId,
              message: `Approval granted for "${t.title}".`,
              metadata: { toolName: t.toolName },
            });
          }

          const budgetCheck = this.budget.incrementStep();
          if (!budgetCheck.isWithinBudget) {
            t.state = 'FAILED';
            t.errorReason = 'Execution budget limit reached';
            this.recordEvent('FAILED', 'Execution budget limit reached', t.taskId, t.assignedAgentId);
            return;
          }

          // Check cancellation immediately before starting tool execution
          if (this.isCancelled) {
            t.state = 'CANCELLED';
            t.errorReason = 'RUN_CANCELLED';
            this.recordEvent('CANCELLED', `Task "${t.title}" cancelled before execution.`, t.taskId, t.assignedAgentId);
            return;
          }

          // Execute Tool with linked per-task AbortSignal and bounded timeout
          const taskController = new AbortController();
          this.activeTaskControllers.set(t.taskId, taskController);
          let taskTimedOut = false;
          const onRunAbort = () => taskController.abort();
          this.runAbortController?.signal.addEventListener('abort', onRunAbort, { once: true });

          let toolTimer: ReturnType<typeof setTimeout> | undefined;
          let toolRes: Awaited<ReturnType<ToolExecutor['executeTool']>>;
          try {
            toolRes = await Promise.race([
              this.toolExecutor.executeTool(
                {
                  callId: `call-${t.taskId}`,
                  toolName: t.toolName,
                  arguments: t.toolArguments || {},
                },
                { signal: taskController.signal }
              ),
              new Promise<Awaited<ReturnType<ToolExecutor['executeTool']>>>((_, reject) => {
                toolTimer = setTimeout(() => {
                  taskTimedOut = true;
                  taskController.abort();
                  reject(new Error('TASK_EXECUTION_TIMEOUT'));
                }, this.taskTimeoutMs);
                if (typeof toolTimer.unref === 'function') toolTimer.unref();
              }),
            ]);
          } finally {
            if (toolTimer) clearTimeout(toolTimer);
            this.runAbortController?.signal.removeEventListener('abort', onRunAbort);
            this.activeTaskControllers.delete(t.taskId);
          }

          // Prevent late responses from overwriting cancelled or timed-out state
          if (taskTimedOut) {
            t.state = 'FAILED';
            t.errorReason = 'TASK_EXECUTION_TIMEOUT';
            trace.record({
              eventType: 'TASK_TIMEOUT',
              status: 'FAILED',
              taskId: t.taskId,
              agentId: t.assignedAgentId,
              message: `Task "${t.title}" timed out after ${this.taskTimeoutMs}ms.`,
              metadata: { errorReason: 'TASK_EXECUTION_TIMEOUT', timeoutMs: this.taskTimeoutMs },
            });
            this.recordEvent('FAILED', `Task "${t.title}" timed out (TASK_EXECUTION_TIMEOUT).`, t.taskId, t.assignedAgentId);
            return;
          }
          if (this.isCancelled || taskController.signal.aborted) {
            t.state = 'CANCELLED';
            t.errorReason = 'RUN_CANCELLED';
            trace.record({
              eventType: 'TASK_CANCELLED',
              status: 'CANCELLED',
              taskId: t.taskId,
              agentId: t.assignedAgentId,
              message: `Task "${t.title}" cancelled (late response ignored).`,
              metadata: { errorReason: 'RUN_CANCELLED' },
            });
            this.recordEvent('CANCELLED', `Task "${t.title}" cancelled (late response ignored).`, t.taskId, t.assignedAgentId);
            return;
          }

          const verification = verifySwarmTaskResult(t, toolRes);
          trace.record({
            eventType: 'VERIFICATION_RESULT',
            status: verification.status === 'VERIFIED' ? 'INFO' : 'FAILED',
            taskId: t.taskId,
            agentId: t.assignedAgentId,
            message: `Verification ${verification.status} for "${t.title}".`,
            metadata: { verificationStatus: verification.status, reason: verification.reason },
          });
          if (toolRes.success && verification.status === 'VERIFIED') {
            t.state = 'COMPLETED';
            t.completedAt = new Date().toISOString();
            t.outputSummary = verification.evidenceSummary || toolRes.observationSummary || 'Task completed successfully.';
            completedTaskIds.add(t.taskId);
            contextStore.recordTaskOutput(t.taskId, t.outputSummary, { verified: true });
            trace.record({
              eventType: 'TASK_COMPLETED',
              status: 'COMPLETED',
              taskId: t.taskId,
              agentId: t.assignedAgentId,
              message: `Completed "${t.title}".`,
              metadata: { wave: waveByTaskId.get(t.taskId), verified: true },
            });
            this.communicator.sendMessage(t.assignedAgentId, t.assignedAgentName, 'AGENT_RESULT', t.outputSummary);
            this.recordEvent('RUNNING', `Task completed: ${t.title} (${t.outputSummary})`, t.taskId, t.assignedAgentId);
            if (this.memoryBridge && this.persistVerifiedOutcomes) {
              try {
                await this.memoryBridge.saveVerifiedOutcome({
                  runId: swarmId,
                  taskId: t.taskId,
                  title: t.title,
                  summary: t.outputSummary,
                  status: t.state,
                  verified: true,
                  project: this.project,
                  timestamp: t.completedAt,
                });
              } catch {
                // Memory persistence is optional and must never fail a verified task
              }
            }
          } else if (toolRes.success && verification.status !== 'VERIFIED') {
            t.state = 'FAILED';
            t.errorReason = `VERIFICATION_${verification.status}: ${verification.reason}`;
            trace.record({
              eventType: 'TASK_FAILED',
              status: 'FAILED',
              taskId: t.taskId,
              agentId: t.assignedAgentId,
              message: `Task verification failed at "${t.title}": ${t.errorReason}`,
              metadata: { errorReason: t.errorReason, wave: waveByTaskId.get(t.taskId) },
            });
            this.recordEvent(
              'FAILED',
              `Task verification failed at "${t.title}": ${t.errorReason}`,
              t.taskId,
              t.assignedAgentId
            );
            return;
          } else {
            t.state = 'FAILED';
            t.errorReason = toolRes.errorReason || 'Tool execution failed.';
            const isNonRetryableError =
              /MISSING_BRIDGE_SESSION|MISSING_APPROVAL_TOKEN|APPROVAL_ARGS_MISMATCH|MISSING_OWNER_IDENTITY|APPROVAL_REJECTED|APPROVAL_TIMEOUT|APPROVAL_CANCELLED|PROCESS_ENUMERATION_TIMEOUT|PROCESS_ENUMERATION_CANCELLED|TASK_EXECUTION_TIMEOUT|REQUEST_CANCELLED|RUN_CANCELLED|TIMEOUT|DENIED|UNAUTHORIZED|FORBIDDEN|APPROVAL_REQUIRED/i.test(
                t.errorReason
              );
            if (isNonRetryableError) {
              trace.record({
                eventType: 'TASK_FAILED',
                status: 'FAILED',
                taskId: t.taskId,
                agentId: t.assignedAgentId,
                message: `Non-retryable failure at "${t.title}": ${t.errorReason}`,
                metadata: { errorReason: t.errorReason, wave: waveByTaskId.get(t.taskId) },
              });
              this.recordEvent(
                'FAILED',
                `Non-retryable failure at "${t.title}": ${t.errorReason}`,
                t.taskId,
                t.assignedAgentId
              );
              return;
            }
            const usedRetries = taskRetries.get(t.taskId) ?? 0;
            if (usedRetries >= this.maxTaskRetries) {
              trace.record({
                eventType: 'TASK_RETRY_EXHAUSTED',
                status: 'FAILED',
                taskId: t.taskId,
                agentId: t.assignedAgentId,
                message: `Retry limit reached (${usedRetries}/${this.maxTaskRetries}) at "${t.title}": ${t.errorReason}`,
                metadata: { attempts: usedRetries, maxRetries: this.maxTaskRetries, errorReason: t.errorReason },
              });
              trace.record({
                eventType: 'TASK_FAILED',
                status: 'FAILED',
                taskId: t.taskId,
                agentId: t.assignedAgentId,
                message: `Task "${t.title}" permanently failed: ${t.errorReason}`,
                metadata: { errorReason: t.errorReason, wave: waveByTaskId.get(t.taskId) },
              });
              this.recordEvent(
                'FAILED',
                `Retry limit reached (${usedRetries}/${this.maxTaskRetries}) at "${t.title}": ${t.errorReason}`,
                t.taskId,
                t.assignedAgentId
              );
              return;
            }
            this.recordEvent('RECOVERING', `Task failed: ${t.title}. Initiating recovery (retry ${usedRetries + 1}/${this.maxTaskRetries})...`, t.taskId, t.assignedAgentId);

            const recStrategy = this.recoveryManager.handleTaskFailure(t, t.errorReason);
            if (recStrategy === 'RETRY_TASK') {
              taskRetries.set(t.taskId, usedRetries + 1);
              trace.record({
                eventType: 'TASK_RETRY',
                status: 'RECOVERING',
                taskId: t.taskId,
                agentId: t.assignedAgentId,
                message: `Scheduling retry ${usedRetries + 1}/${this.maxTaskRetries} for "${t.title}".`,
                metadata: { attempt: usedRetries + 1, maxRetries: this.maxTaskRetries, errorReason: t.errorReason },
              });
              t.state = 'WAITING'; // Retry on next iteration
            } else if (recStrategy === 'ABORT_SWARM') {
              trace.record({
                eventType: 'TASK_FAILED',
                status: 'FAILED',
                taskId: t.taskId,
                agentId: t.assignedAgentId,
                message: `Unrecoverable task failure at "${t.title}".`,
                metadata: { errorReason: t.errorReason },
              });
              this.recordEvent('FAILED', `Unrecoverable task failure at "${t.title}".`, t.taskId, t.assignedAgentId);
            }
          }
        } else {
          t.state = 'COMPLETED';
          t.completedAt = new Date().toISOString();
          t.outputSummary = 'Task completed without tool execution.';
          completedTaskIds.add(t.taskId);
          contextStore.recordTaskOutput(t.taskId, t.outputSummary, { verified: true });
          trace.record({
            eventType: 'TASK_COMPLETED',
            status: 'COMPLETED',
            taskId: t.taskId,
            agentId: t.assignedAgentId,
            message: `Completed "${t.title}" (no tool execution).`,
            metadata: { wave: waveByTaskId.get(t.taskId), verified: true },
          });
        }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'TASK_EXECUTION_EXCEPTION';
          t.state = 'FAILED';
          t.errorReason = msg === 'TASK_EXECUTION_TIMEOUT' ? 'TASK_EXECUTION_TIMEOUT' : msg;
          trace.record({
            eventType: msg === 'TASK_EXECUTION_TIMEOUT' ? 'TASK_TIMEOUT' : 'TASK_FAILED',
            status: 'FAILED',
            taskId: t.taskId,
            agentId: t.assignedAgentId,
            message: `Task "${t.title}" failed (${t.errorReason}).`,
            metadata: { errorReason: t.errorReason, wave: waveByTaskId.get(t.taskId) },
          });
          this.recordEvent('FAILED', `Task "${t.title}" failed (${t.errorReason}).`, t.taskId, t.assignedAgentId);
        } finally {
          if (recoveryClaimAcquired && this.recoveryPolicy?.releaseClaim) {
            try {
              const claimFinal: 'COMPLETED' | 'FAILED' | 'MANUAL_REVIEW_REQUIRED' | 'CANCELLED' =
                t.state === 'COMPLETED'
                  ? 'COMPLETED'
                  : t.state === 'CANCELLED'
                    ? 'CANCELLED'
                    : recoveryClaimFinalStatus;
              await this.recoveryPolicy.releaseClaim(t.taskId, claimFinal);
            } catch {
              // Claim finalization error must not mask task state
            }
          }
          activeTaskOwners.delete(t.taskId);
        }
      };

      for (let i = 0; i < readyTasks.length; i += this.maxConcurrency) {
        if (this.isCancelled) break;
        const batch = readyTasks.slice(i, i + this.maxConcurrency);
        await Promise.all(batch.map((task) => runSingleTask(task)));
      }
      plan.progress = this.scheduler.calculateProgress(plan.tasks);
    }

    // Conflict Resolution Check
    const sampleConflict = this.conflictResolver.detectConflict(
      plan.tasks[0]?.taskId || 't-1',
      'Environment Readiness',
      agents[0]?.agentId || 'a1',
      'System RAM 16GB pass',
      agents[1]?.agentId || 'a2',
      'System RAM 16GB pass'
    );
    if (sampleConflict) {
      contextStore.addConflict(sampleConflict);
    }

    if (this.isCancelled) {
      for (const t of plan.tasks) {
        if (t.state !== 'COMPLETED' && t.state !== 'FAILED' && t.state !== 'CANCELLED') {
          t.state = 'CANCELLED';
          t.errorReason = 'RUN_CANCELLED';
        }
      }
    }
    this.activeTaskControllers.clear();
    plan.status = this.isCancelled
      ? 'CANCELLED'
      : plan.tasks.every((t) => t.state === 'COMPLETED')
        ? 'COMPLETED'
        : 'FAILED';
    plan.completedAt = new Date().toISOString();
    trace.record({
      eventType:
        plan.status === 'COMPLETED'
          ? 'RUN_COMPLETED'
          : plan.status === 'CANCELLED'
            ? 'RUN_CANCELLED'
            : 'RUN_FAILED',
      status: plan.status,
      message: `Swarm run finished with status: ${plan.status}.`,
      metadata: {
        tasksCompleted: plan.tasks.filter((t) => t.state === 'COMPLETED').length,
        totalTasks: plan.tasks.length,
        durationSeconds: (Date.now() - startedAt) / 1000,
      },
    });
    this.recordEvent(plan.status, `Multi-Agent Swarm execution finished with status: ${plan.status}`);

    const result = this.synthesizer.synthesizeSwarmResult(
      plan.swarmId,
      missionId,
      goal,
      plan.tasks,
      contextStore.getContext(),
      this.events,
      this.communicator.getMessages(),
      (Date.now() - startedAt) / 1000,
      plan.status
    );
    return {
      ...result,
      handoffs: this.communicator.getHandoffs(),
      trace: trace.getEvents(),
      executionWaves: validation.executionWaves,
    };
  }
}
