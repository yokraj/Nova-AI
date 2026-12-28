import { SwarmContext, SwarmConflict, SwarmTask } from '../types/swarm';

export interface ScopedTaskContext {
  goal: string;
  taskId: string;
  assignedAgentId: string;
  assignedAgentName: string;
  taskDescription: string;
  dependencyOutputs: Record<string, string>;
}

const DEFAULT_MAX_DEP_CHARS = 400;
const DEFAULT_MAX_TOTAL_CHARS = 1500;

export class SwarmContextStore {
  private context: SwarmContext;
  private verifiedTaskIds = new Set<string>();

  constructor(missionId: string, goal: string) {
    this.context = {
      missionId,
      goal,
      taskOutputs: {},
      sharedFindings: [],
      memoryReferences: ['mem-ref-defaults'],
      knowledgeReferences: ['kn-entity-project'],
      activeWarnings: [],
      conflicts: [],
    };
  }

  recordTaskOutput(
    taskId: string,
    outputSummary: string,
    options?: { verified?: boolean }
  ): void {
    this.context.taskOutputs[taskId] = outputSummary;
    this.context.sharedFindings.push(`[Task ${taskId}]: ${outputSummary}`);
    if (options?.verified === false) {
      this.verifiedTaskIds.delete(taskId);
    } else {
      this.verifiedTaskIds.add(taskId);
    }
  }

  hasVerifiedOutput(taskId: string): boolean {
    return (
      this.verifiedTaskIds.has(taskId) &&
      typeof this.context.taskOutputs[taskId] === 'string'
    );
  }

  getBoundedDependencyOutput(
    depId: string,
    maxChars: number = DEFAULT_MAX_DEP_CHARS,
    options?: { verifiedOnly?: boolean }
  ): { value: string; truncated: boolean } | null {
    if (options?.verifiedOnly && !this.verifiedTaskIds.has(depId)) {
      return null;
    }
    const raw = this.context.taskOutputs[depId];
    if (typeof raw !== 'string') return null;
    if (raw.length <= maxChars) {
      return { value: raw, truncated: false };
    }
    const limit = Math.max(0, maxChars - 3);
    return { value: `${raw.slice(0, limit)}...`, truncated: true };
  }

  addWarning(warningText: string): void {
    this.context.activeWarnings.push(warningText);
  }

  addConflict(conflict: SwarmConflict): void {
    this.context.conflicts.push(conflict);
  }

  getContext(): SwarmContext {
    return { ...this.context };
  }

  /**
   * Returns a strictly scoped, size-bounded context containing ONLY the outputs
   * of this task's declared upstream dependencies (never unrelated tasks).
   */
  buildTaskContext(
    task: Pick<SwarmTask, 'taskId' | 'description' | 'assignedAgentId' | 'assignedAgentName' | 'dependencies'>,
    maxCharsPerDep: number = DEFAULT_MAX_DEP_CHARS,
    maxTotalChars: number = DEFAULT_MAX_TOTAL_CHARS,
    options?: { verifiedOnly?: boolean }
  ): ScopedTaskContext {
    const dependencyOutputs: Record<string, string> = {};
    let totalChars = 0;

    for (const depId of task.dependencies) {
      if (options?.verifiedOnly && !this.verifiedTaskIds.has(depId)) continue;
      const raw = this.context.taskOutputs[depId];
      if (typeof raw !== 'string') continue;
      if (totalChars >= maxTotalChars) break;
      const remaining = maxTotalChars - totalChars;
      const limit = Math.min(maxCharsPerDep, remaining);
      const bounded = raw.length > limit ? `${raw.slice(0, Math.max(0, limit - 3))}...` : raw;
      dependencyOutputs[depId] = bounded;
      totalChars += bounded.length;
    }

    return {
      goal: this.context.goal.slice(0, 500),
      taskId: task.taskId,
      assignedAgentId: task.assignedAgentId,
      assignedAgentName: task.assignedAgentName,
      taskDescription: task.description.slice(0, 500),
      dependencyOutputs,
    };
  }
}
