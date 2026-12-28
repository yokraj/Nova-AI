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

export interface SwarmOrchestratorOptions {
  approvalHandler?: SwarmApprovalHandler;
  approvalTimeoutMs?: number;
  maxTaskRetries?: number;
  useLocalLlmPlanner?: boolean;
  allowDeterministicFallback?: boolean;
  llmPlanner?: SwarmLlmPlanner;
  memoryBridge?: SwarmMemoryBridge;
}

import {
  getSwarmToolRiskLevel,
  SWARM_TOOL_RISK_POLICY,
  validateSwarmPlan,
} from '../planner/swarmPlanValidator';
import { SwarmLlmPlanner } from '../planner/swarmLlmPlanner';
import { verifySwarmTaskResult } from '../verification/swarmResultVerifier';
import { SwarmMemoryBridge } from '../context/swarmMemoryBridge';

export { getSwarmToolRiskLevel, SWARM_TOOL_RISK_POLICY };

const DEFAULT_MAX_TASK_RETRIES = 2;
const DEFAULT_APPROVAL_TIMEOUT_MS = 60_000;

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
  private maxTaskRetries: number;
  private useLocalLlmPlanner: boolean;
  private allowDeterministicFallback?: boolean;
  private llmPlanner: SwarmLlmPlanner;
  private memoryBridge?: SwarmMemoryBridge;

  private events: SwarmEvent[] = [];
  private isCancelled = false;

  constructor(
    sessionTokenProvider?: () => string | undefined,
    approvalTokenProvider?: ApprovalTokenProvider,
    options?: SwarmOrchestratorOptions
  ) {
    this.toolExecutor = new ToolExecutor(sessionTokenProvider, approvalTokenProvider);
    this.approvalHandler = options?.approvalHandler;
    this.approvalTimeoutMs = options?.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
    this.maxTaskRetries = options?.maxTaskRetries ?? DEFAULT_MAX_TASK_RETRIES;
    this.useLocalLlmPlanner = options?.useLocalLlmPlanner ?? false;
    this.allowDeterministicFallback = options?.allowDeterministicFallback;
    this.llmPlanner = options?.llmPlanner ?? new SwarmLlmPlanner();
    this.memoryBridge = options?.memoryBridge;
  }

  cancelSwarm(): void {
    this.isCancelled = true;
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
    this.isCancelled = false;
    const missionId = `mission-${Date.now()}`;

    this.recordEvent('PLANNING', `Initiating Multi-Agent Swarm Collaboration for goal: "${goal}"`);

    let memoryReferences: Awaited<ReturnType<SwarmMemoryBridge['searchReadOnly']>>['items'] = [];
    if (this.memoryBridge) {
      const mem = await this.memoryBridge.searchReadOnly(goal);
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
    if (this.useLocalLlmPlanner) {
      const fullRoster = this.agentSelector.getAvailableRoster();
      const planned = await this.llmPlanner.planGoal(goal, fullRoster, {
        allowDeterministicFallback: this.allowDeterministicFallback,
        memoryReferences,
      });
      if (!planned.ok) {
        this.recordEvent('FAILED', `LLM planning failed: ${planned.error || 'UNKNOWN'}`);
        const contextStore = new SwarmContextStore(missionId, goal);
        return this.synthesizer.synthesizeSwarmResult(
          `swarm-${Date.now()}`,
          missionId,
          goal,
          [],
          contextStore.getContext(),
          this.events,
          this.communicator.getMessages(),
          Date.now() - startedAt
        );
      }
      tasks = planned.tasks;
      dependencies = planned.dependencies;
      agents = this.agentSelector.resolveAgentsByIds(tasks.map((t) => t.assignedAgentId));
      this.recordEvent(
        'PLANNING',
        planned.planningMode === 'LLM'
          ? `Dynamically selected ${agents.length} agent(s) and planned ${tasks.length} task(s) via local LLM (${planned.modelUsed}).`
          : `Fell back to deterministic planner (${planned.fallbackReason}): ${agents.length} agent(s), ${tasks.length} task(s).`
      );
    } else {
      agents = this.agentSelector.selectAgentsForGoal(goal);
      this.recordEvent('PLANNING', `Selected ${agents.length} specialized agents: ${agents.map((a) => a.name).join(', ')}`);
      const det = this.decomposer.decomposeGoal(goal, agents);
      tasks = det.tasks;
      dependencies = det.dependencies;
      this.recordEvent('PLANNING', `Decomposed goal into ${tasks.length} atomic DAG tasks.`);
    }

    // Step 2.5: Strict Plan Schema & DAG Validation (fail closed)
    const validation = validateSwarmPlan(
      { tasks, dependencies },
      agents.map((a) => a.agentId)
    );
    if (!validation.valid) {
      const details = validation.errors.map((e) => `${e.code}${e.taskId ? ` (${e.taskId})` : ''}: ${e.message}`).join('; ');
      this.recordEvent('FAILED', `Plan validation failed (PLAN_VALIDATION_FAILED): ${details}`);
      for (const t of tasks) {
        t.state = 'CANCELLED';
        t.errorReason = 'PLAN_VALIDATION_FAILED';
      }
      const contextStore = new SwarmContextStore(missionId, goal);
      return this.synthesizer.synthesizeSwarmResult(
        `swarm-${Date.now()}`,
        missionId,
        goal,
        tasks,
        contextStore.getContext(),
        this.events,
        this.communicator.getMessages(),
        Date.now() - startedAt
      );
    }

    const contextStore = new SwarmContextStore(missionId, goal);
    const taskRetries = new Map<string, number>();

    // Initial Plan State
    const plan: SwarmExecutionPlan = {
      swarmId: `swarm-${Date.now()}`,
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

    // Step 3: Execution Loop via Parallel / Dependency Scheduler
    while (!this.scheduler.isSwarmComplete(plan.tasks)) {
      if (this.isCancelled) {
        return this.synthesizer.synthesizeSwarmResult(
          plan.swarmId,
          missionId,
          goal,
          plan.tasks,
          contextStore.getContext(),
          this.events,
          this.communicator.getMessages(),
          (Date.now() - startedAt) / 1000
        );
      }

      const readyTasks = this.scheduler.getReadyTasks(plan.tasks);

      if (readyTasks.length === 0) {
        // No ready tasks remaining while incomplete indicates blocked dependency failure
        break;
      }

      // Execute ready tasks in parallel
      const taskPromises = readyTasks.map(async (t) => {
        t.state = 'RUNNING';
        t.startedAt = new Date().toISOString();
        const scopedContext = contextStore.buildTaskContext(t);
        const depCount = Object.keys(scopedContext.dependencyOutputs).length;
        if (depCount > 0) {
          this.communicator.sendMessage(
            t.assignedAgentId,
            t.assignedAgentName,
            'AGENT_HANDOFF',
            `Received bounded context from ${depCount} upstream task(s).`,
            scopedContext
          );
        }
        this.recordEvent('RUNNING', `Agent "${t.assignedAgentName}" started task: ${t.title}`, t.taskId, t.assignedAgentId);

        // Tool Permission Check
        if (t.toolName) {
          const perm = this.permissionGuard.evaluateToolPermission({
            callId: `call-${t.taskId}`,
            toolName: t.toolName,
            arguments: t.toolArguments || {},
            riskLevel: getSwarmToolRiskLevel(t.toolName),
          });

          if (perm.requiresApproval) {
            t.state = 'AWAITING_APPROVAL';
            this.recordEvent('AWAITING_APPROVAL', `Task "${t.title}" requires user approval: ${perm.reason}`, t.taskId, t.assignedAgentId);
            this.communicator.sendMessage(t.assignedAgentId, t.assignedAgentName, 'AGENT_APPROVAL_REQUIRED', perm.reason);

            if (!this.approvalHandler) {
              t.errorReason = 'APPROVAL_REQUIRED';
              this.recordEvent(
                'AWAITING_APPROVAL',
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
              this.recordEvent('FAILED', `Task "${t.title}" blocked (${t.errorReason}).`, t.taskId, t.assignedAgentId);
              return;
            }

            if (this.isCancelled || !decision || !decision.approved) {
              t.state = 'FAILED';
              t.errorReason = this.isCancelled ? 'APPROVAL_CANCELLED' : 'APPROVAL_REJECTED';
              this.recordEvent(
                'FAILED',
                `Task "${t.title}" not executed (${t.errorReason}${decision?.reason ? `: ${decision.reason}` : ''}).`,
                t.taskId,
                t.assignedAgentId
              );
              return;
            }
          }

          const budgetCheck = this.budget.incrementStep();
          if (!budgetCheck.isWithinBudget) {
            t.state = 'FAILED';
            t.errorReason = 'Execution budget limit reached';
            this.recordEvent('FAILED', 'Execution budget limit reached', t.taskId, t.assignedAgentId);
            return;
          }

          // Execute Tool
          const toolRes = await this.toolExecutor.executeTool({
            callId: `call-${t.taskId}`,
            toolName: t.toolName,
            arguments: t.toolArguments || {},
          });

          const verification = verifySwarmTaskResult(t, toolRes);
          if (toolRes.success && verification.status === 'VERIFIED') {
            t.state = 'COMPLETED';
            t.completedAt = new Date().toISOString();
            t.outputSummary = verification.evidenceSummary || toolRes.observationSummary || 'Task completed successfully.';
            contextStore.recordTaskOutput(t.taskId, t.outputSummary);
            this.communicator.sendMessage(t.assignedAgentId, t.assignedAgentName, 'AGENT_RESULT', t.outputSummary);
            this.recordEvent('RUNNING', `Task completed: ${t.title} (${t.outputSummary})`, t.taskId, t.assignedAgentId);
          } else if (toolRes.success && verification.status !== 'VERIFIED') {
            t.state = 'FAILED';
            t.errorReason = `VERIFICATION_${verification.status}: ${verification.reason}`;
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
              /MISSING_BRIDGE_SESSION|MISSING_APPROVAL_TOKEN|APPROVAL_ARGS_MISMATCH|MISSING_OWNER_IDENTITY|APPROVAL_REJECTED|APPROVAL_TIMEOUT|APPROVAL_CANCELLED|PROCESS_ENUMERATION_TIMEOUT|DENIED|UNAUTHORIZED|FORBIDDEN|APPROVAL_REQUIRED/i.test(
                t.errorReason
              );
            if (isNonRetryableError) {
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
              t.state = 'WAITING'; // Retry on next iteration
            } else if (recStrategy === 'ABORT_SWARM') {
              this.recordEvent('FAILED', `Unrecoverable task failure at "${t.title}".`, t.taskId, t.assignedAgentId);
            }
          }
        } else {
          t.state = 'COMPLETED';
          t.completedAt = new Date().toISOString();
          t.outputSummary = 'Task completed without tool execution.';
          contextStore.recordTaskOutput(t.taskId, t.outputSummary);
        }
      });

      await Promise.all(taskPromises);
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

    plan.status = plan.tasks.every((t) => t.state === 'COMPLETED') ? 'COMPLETED' : 'FAILED';
    plan.completedAt = new Date().toISOString();
    this.recordEvent(plan.status, `Multi-Agent Swarm execution finished with status: ${plan.status}`);

    return this.synthesizer.synthesizeSwarmResult(
      plan.swarmId,
      missionId,
      goal,
      plan.tasks,
      contextStore.getContext(),
      this.events,
      this.communicator.getMessages(),
      (Date.now() - startedAt) / 1000
    );
  }
}
