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

  recordTaskOutput(taskId: string, outputSummary: string): void {
    this.context.taskOutputs[taskId] = outputSummary;
    this.context.sharedFindings.push(`[Task ${taskId}]: ${outputSummary}`);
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
    maxTotalChars: number = DEFAULT_MAX_TOTAL_CHARS
  ): ScopedTaskContext {
    const dependencyOutputs: Record<string, string> = {};
    let totalChars = 0;

    for (const depId of task.dependencies) {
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
