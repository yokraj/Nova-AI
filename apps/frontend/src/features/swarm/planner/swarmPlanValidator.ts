export const MAX_PLAN_TASKS = 20;
export const MAX_TASK_DEPENDENCIES = 10;

export const SWARM_TOOL_RISK_POLICY: Record<string, 'LOW' | 'HIGH'> = {
  'system.get_info': 'LOW',
  'system.process_list': 'LOW',
  'filesystem.read_file': 'LOW',
  'filesystem.create_directory': 'HIGH',
  'filesystem.create_file': 'HIGH',
  'filesystem.write_file': 'HIGH',
};

export function getSwarmToolRiskLevel(toolName: string): 'LOW' | 'HIGH' {
  if (Object.prototype.hasOwnProperty.call(SWARM_TOOL_RISK_POLICY, toolName)) {
    return SWARM_TOOL_RISK_POLICY[toolName];
  }
  // Fail closed: unknown tools always require explicit approval
  return 'HIGH';
}

interface ToolArgSchema {
  required: string[];
  allowed: string[];
  nonEmptyStrings: string[];
}

const TOOL_ARG_SCHEMAS: Record<string, ToolArgSchema> = {
  'system.get_info': { required: [], allowed: [], nonEmptyStrings: [] },
  'system.process_list': { required: [], allowed: [], nonEmptyStrings: [] },
  'filesystem.read_file': { required: ['path'], allowed: ['path'], nonEmptyStrings: ['path'] },
  'filesystem.create_directory': { required: ['path'], allowed: ['path'], nonEmptyStrings: ['path'] },
  'filesystem.create_file': { required: ['path'], allowed: ['path'], nonEmptyStrings: ['path'] },
  'filesystem.write_file': { required: ['path', 'content'], allowed: ['path', 'content'], nonEmptyStrings: ['path'] },
};

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface PlanValidationError {
  code: string;
  message: string;
  taskId?: string;
  field?: string;
}

export interface PlanValidationAgentCapability {
  agentId: string;
  tools: string[];
  isAvailable?: boolean;
}

export interface PlanValidationOptions {
  agents?: PlanValidationAgentCapability[];
  enforceAgentCapabilities?: boolean;
}

export interface PlanValidationResult {
  valid: boolean;
  errors: PlanValidationError[];
  topologicalOrder: string[];
  executionWaves: string[][];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasDangerousOwnKey(obj: Record<string, unknown>): string | null {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (DANGEROUS_KEYS.has(key)) return key;
  }
  return null;
}

/**
 * Deterministic, fail-closed validator for Swarm execution plans and DAGs.
 * Treats every plan as untrusted input. Never mutates or partially executes invalid plans.
 */
export function validateSwarmPlan(
  plan: unknown,
  allowedAgentIds?: Iterable<string>,
  options?: PlanValidationOptions
): PlanValidationResult {
  const errors: PlanValidationError[] = [];

  if (!isPlainObject(plan)) {
    return {
      valid: false,
      errors: [{ code: 'INVALID_PLAN_OBJECT', message: 'Plan must be a plain object.' }],
      topologicalOrder: [],
      executionWaves: [],
    };
  }

  const dangerousPlanKey = hasDangerousOwnKey(plan);
  if (dangerousPlanKey) {
    return {
      valid: false,
      errors: [
        {
          code: 'DANGEROUS_KEY',
          field: dangerousPlanKey,
          message: `Disallowed key "${dangerousPlanKey}" in plan object.`,
        },
      ],
      topologicalOrder: [],
      executionWaves: [],
    };
  }

  const tasks = plan.tasks;
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return {
      valid: false,
      errors: [{ code: 'INVALID_TASKS', field: 'tasks', message: 'Plan must include a non-empty tasks array.' }],
      topologicalOrder: [],
      executionWaves: [],
    };
  }

  if (tasks.length > MAX_PLAN_TASKS) {
    return {
      valid: false,
      errors: [
        {
          code: 'MAX_TASKS_EXCEEDED',
          field: 'tasks',
          message: `Plan has ${tasks.length} tasks, exceeding maximum of ${MAX_PLAN_TASKS}.`,
        },
      ],
      topologicalOrder: [],
      executionWaves: [],
    };
  }

  const allowedAgentsSet = allowedAgentIds ? new Set(allowedAgentIds) : null;
  const agentCapById = options?.agents
    ? new Map(options.agents.map((a) => [a.agentId, a]))
    : null;
  const enforceCapabilities = Boolean(options?.enforceAgentCapabilities && agentCapById);
  const taskIdSet = new Set<string>();
  const taskDeps = new Map<string, string[]>();

  for (let i = 0; i < tasks.length; i++) {
    const raw = tasks[i];
    if (!isPlainObject(raw)) {
      errors.push({
        code: 'INVALID_TASK_OBJECT',
        field: `tasks[${i}]`,
        message: 'Task entry must be a plain object.',
      });
      continue;
    }

    const dangerousTaskKey = hasDangerousOwnKey(raw);
    if (dangerousTaskKey) {
      errors.push({
        code: 'DANGEROUS_KEY',
        field: `tasks[${i}].${dangerousTaskKey}`,
        message: `Disallowed key "${dangerousTaskKey}" in task object.`,
      });
      continue;
    }

    const taskId = typeof raw.taskId === 'string' ? raw.taskId.trim() : '';
    if (!taskId) {
      errors.push({
        code: 'MISSING_TASK_ID',
        field: `tasks[${i}].taskId`,
        message: 'Task must have a non-empty string taskId.',
      });
      continue;
    }

    if (taskIdSet.has(taskId)) {
      errors.push({
        code: 'DUPLICATE_TASK_ID',
        taskId,
        field: 'taskId',
        message: `Duplicate taskId "${taskId}".`,
      });
      continue;
    }
    taskIdSet.add(taskId);

    if (typeof raw.title !== 'string' || !raw.title.trim()) {
      errors.push({ code: 'MISSING_TITLE', taskId, field: 'title', message: 'Task title must be a non-empty string.' });
    }

    if (typeof raw.description !== 'string' || !raw.description.trim()) {
      errors.push({
        code: 'MISSING_DESCRIPTION',
        taskId,
        field: 'description',
        message: 'Task description must be a non-empty string.',
      });
    }

    const agentId = typeof raw.assignedAgentId === 'string' ? raw.assignedAgentId.trim() : '';
    if (!agentId) {
      errors.push({
        code: 'MISSING_AGENT_ID',
        taskId,
        field: 'assignedAgentId',
        message: 'Task must assign a non-empty assignedAgentId.',
      });
    } else if (allowedAgentsSet && !allowedAgentsSet.has(agentId)) {
      errors.push({
        code: 'INVALID_AGENT_ID',
        taskId,
        field: 'assignedAgentId',
        message: `Agent "${agentId}" is not in the allowed agent roster.`,
      });
    } else if (agentCapById) {
      const cap = agentCapById.get(agentId);
      if (cap && cap.isAvailable === false) {
        errors.push({
          code: 'AGENT_UNAVAILABLE',
          taskId,
          field: 'assignedAgentId',
          message: `Agent "${agentId}" is currently unavailable.`,
        });
      } else if (
        enforceCapabilities &&
        cap &&
        typeof raw.toolName === 'string' &&
        Object.prototype.hasOwnProperty.call(TOOL_ARG_SCHEMAS, raw.toolName) &&
        !cap.tools.includes(raw.toolName)
      ) {
        errors.push({
          code: 'MISSING_AGENT_CAPABILITY',
          taskId,
          field: 'assignedAgentId',
          message: `Agent "${agentId}" does not declare tool "${raw.toolName}" in its registered capabilities.`,
        });
      }
    }

    // Tool & argument schema validation
    if (raw.toolName !== undefined) {
      if (typeof raw.toolName !== 'string' || !Object.prototype.hasOwnProperty.call(TOOL_ARG_SCHEMAS, raw.toolName)) {
        errors.push({
          code: 'UNKNOWN_TOOL',
          taskId,
          field: 'toolName',
          message: `Tool "${String(raw.toolName)}" is not a registered Swarm tool.`,
        });
      } else {
        const schema = TOOL_ARG_SCHEMAS[raw.toolName];
        const args = raw.toolArguments === undefined ? {} : raw.toolArguments;
        if (!isPlainObject(args)) {
          errors.push({
            code: 'INVALID_TOOL_ARGUMENTS',
            taskId,
            field: 'toolArguments',
            message: 'toolArguments must be a plain object.',
          });
        } else {
          const dangerousArgKey = hasDangerousOwnKey(args);
          if (dangerousArgKey) {
            errors.push({
              code: 'DANGEROUS_KEY',
              taskId,
              field: `toolArguments.${dangerousArgKey}`,
              message: `Disallowed key "${dangerousArgKey}" in toolArguments.`,
            });
          } else {
            const allowedSet = new Set(schema.allowed);
            for (const key of Object.keys(args)) {
              if (!allowedSet.has(key)) {
                errors.push({
                  code: 'UNEXPECTED_TOOL_ARGUMENT',
                  taskId,
                  field: `toolArguments.${key}`,
                  message: `Unexpected argument "${key}" for tool "${raw.toolName}".`,
                });
              }
            }
            for (const reqKey of schema.required) {
              if (!Object.prototype.hasOwnProperty.call(args, reqKey) || typeof args[reqKey] !== 'string') {
                errors.push({
                  code: 'MISSING_OR_INVALID_TOOL_ARGUMENT',
                  taskId,
                  field: `toolArguments.${reqKey}`,
                  message: `Required string argument "${reqKey}" is missing or invalid for tool "${raw.toolName}".`,
                });
              } else if (schema.nonEmptyStrings.includes(reqKey) && !(args[reqKey] as string).trim()) {
                errors.push({
                  code: 'EMPTY_TOOL_ARGUMENT',
                  taskId,
                  field: `toolArguments.${reqKey}`,
                  message: `Argument "${reqKey}" cannot be empty for tool "${raw.toolName}".`,
                });
              }
            }
          }
        }
      }
    }

    // Dependency array validation
    if (!Array.isArray(raw.dependencies)) {
      errors.push({
        code: 'INVALID_DEPENDENCIES',
        taskId,
        field: 'dependencies',
        message: 'Task dependencies must be an array of taskId strings.',
      });
      taskDeps.set(taskId, []);
    } else {
      if (raw.dependencies.length > MAX_TASK_DEPENDENCIES) {
        errors.push({
          code: 'MAX_DEPENDENCIES_EXCEEDED',
          taskId,
          field: 'dependencies',
          message: `Task "${taskId}" has ${raw.dependencies.length} dependencies, exceeding maximum of ${MAX_TASK_DEPENDENCIES}.`,
        });
      }
      const seenDeps = new Set<string>();
      const validDeps: string[] = [];
      for (const dep of raw.dependencies) {
        if (typeof dep !== 'string' || !dep.trim()) {
          errors.push({
            code: 'INVALID_DEPENDENCY_ID',
            taskId,
            field: 'dependencies',
            message: 'Dependency ID must be a non-empty string.',
          });
          continue;
        }
        if (dep === taskId) {
          errors.push({
            code: 'SELF_DEPENDENCY',
            taskId,
            field: 'dependencies',
            message: `Task "${taskId}" cannot depend on itself.`,
          });
          continue;
        }
        if (seenDeps.has(dep)) {
          errors.push({
            code: 'DUPLICATE_DEPENDENCY',
            taskId,
            field: 'dependencies',
            message: `Duplicate dependency "${dep}" on task "${taskId}".`,
          });
          continue;
        }
        seenDeps.add(dep);
        validDeps.push(dep);
      }
      taskDeps.set(taskId, validDeps);
    }
  }

  // Referential integrity check
  for (const [taskId, deps] of taskDeps.entries()) {
    for (const dep of deps) {
      if (!taskIdSet.has(dep)) {
        errors.push({
          code: 'MISSING_DEPENDENCY',
          taskId,
          field: 'dependencies',
          message: `Dependency "${dep}" referenced by task "${taskId}" does not exist.`,
        });
      }
    }
  }

  // Cycle detection, execution waves & topological order (level-by-level Kahn's algorithm)
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const id of taskIdSet) {
    inDegree.set(id, 0);
    adjacency.set(id, []);
  }
  for (const [taskId, deps] of taskDeps.entries()) {
    for (const dep of deps) {
      if (taskIdSet.has(dep)) {
        adjacency.get(dep)!.push(taskId);
        inDegree.set(taskId, (inDegree.get(taskId) ?? 0) + 1);
      }
    }
  }

  let currentWave: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) currentWave.push(id);
  }
  currentWave.sort();

  const executionWaves: string[][] = [];
  const topologicalOrder: string[] = [];
  while (currentWave.length > 0) {
    executionWaves.push(currentWave);
    topologicalOrder.push(...currentWave);
    const nextWave: string[] = [];
    for (const curr of currentWave) {
      for (const next of adjacency.get(curr) ?? []) {
        const nextDeg = (inDegree.get(next) ?? 0) - 1;
        inDegree.set(next, nextDeg);
        if (nextDeg === 0) nextWave.push(next);
      }
    }
    nextWave.sort();
    currentWave = nextWave;
  }

  if (topologicalOrder.length !== taskIdSet.size) {
    errors.push({
      code: 'CYCLIC_DEPENDENCY',
      field: 'dependencies',
      message: 'Plan DAG contains a dependency cycle.',
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    topologicalOrder: errors.length === 0 ? topologicalOrder : [],
    executionWaves: errors.length === 0 ? executionWaves : [],
  };
}
