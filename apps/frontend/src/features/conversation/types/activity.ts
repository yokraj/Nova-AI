export type ActivityStageId =
  | 'understanding'
  | 'thinking'
  | 'recalling_context'
  | 'searching'
  | 'reading_files'
  | 'examining_code'
  | 'researching'
  | 'planning'
  | 'performing_action'
  | 'analyzing_results'
  | 'verifying'
  | 'preparing_answer';

export type ActivityStepStatus = 'active' | 'done' | 'error' | 'cancelled';

export interface ActivityStep {
  id: string;
  stage: ActivityStageId;
  label: string;
  detail?: string;
  status: ActivityStepStatus;
  timestamp: number;
}

export const ACTIVITY_STAGE_LABELS: Record<ActivityStageId, string> = {
  understanding: 'Understanding your question',
  thinking: 'Thinking through the problem',
  recalling_context: 'Recalling relevant context',
  searching: 'Searching relevant information',
  reading_files: 'Reading your files',
  examining_code: 'Examining your code',
  researching: 'Researching the topic',
  planning: 'Planning the next steps',
  performing_action: 'Performing the requested action',
  analyzing_results: 'Analyzing the results',
  verifying: 'Verifying the outcome',
  preparing_answer: 'Preparing your answer',
};

const TOOL_TO_STAGE: Record<string, ActivityStageId> = {
  read_document: 'reading_files',
  'filesystem.read_file': 'reading_files',
  analyze_code: 'examining_code',
  calculate_math: 'analyzing_results',
  open_application: 'performing_action',
  close_application: 'performing_action',
  create_file: 'performing_action',
  file_operation: 'performing_action',
  system_control: 'performing_action',
  'filesystem.create_directory': 'performing_action',
  'filesystem.write_file': 'performing_action',
  'system.get_info': 'searching',
  'system.process_list': 'searching',
  verify_application: 'verifying',
};

export function createActivityStep(
  id: string,
  stage: ActivityStageId,
  status: ActivityStepStatus,
  detail?: string,
  timestamp: number = Date.now()
): ActivityStep {
  return {
    id,
    stage,
    label: ACTIVITY_STAGE_LABELS[stage],
    ...(detail ? { detail } : {}),
    status,
    timestamp,
  };
}

/**
 * Deduplicates activity steps by `id` while preserving first-seen order
 * (and upgrading status/detail if a later update arrives for the same step).
 */
export function mergeActivitySteps(
  existing: ActivityStep[],
  incoming: ActivityStep[]
): ActivityStep[] {
  const map = new Map<string, ActivityStep>();
  const order: string[] = [];
  for (const step of [...existing, ...incoming]) {
    if (!step || !step.id) continue;
    if (!map.has(step.id)) {
      order.push(step.id);
    }
    map.set(step.id, step);
  }
  return order.map((id) => map.get(id)!);
}

/**
 * Builds an honest, user-friendly completed activity summary strictly from
 * actual backend `execute_chat` response metadata (`verification`, `tool_calls`).
 * Never invents stages that did not occur and never exposes internal debug strings.
 */
export function buildActivityFromInferenceResponse(
  data: Record<string, unknown>,
  options?: { cancelled?: boolean; failed?: boolean; now?: number }
): ActivityStep[] {
  const now = options?.now ?? Date.now();
  const steps: ActivityStep[] = [];
  const finalStatus: ActivityStepStatus = options?.cancelled
    ? 'cancelled'
    : options?.failed
      ? 'error'
      : 'done';

  steps.push(createActivityStep('understanding', 'understanding', 'done', undefined, now));

  const verification =
    data?.verification && typeof data.verification === 'object'
      ? (data.verification as Record<string, unknown>)
      : null;

  const memoryRag =
    verification?.memory_rag && typeof verification.memory_rag === 'object'
      ? (verification.memory_rag as Record<string, unknown>)
      : null;

  const retrievedCount =
    typeof memoryRag?.retrieved_count === 'number' ? memoryRag.retrieved_count : 0;
  if (retrievedCount > 0) {
    steps.push(
      createActivityStep(
        'recalling_context',
        'recalling_context',
        'done',
        retrievedCount === 1 ? '1 saved memory referenced' : `${retrievedCount} saved memories referenced`,
        now + 1
      )
    );
  }

  const toolCalls = Array.isArray(data?.tool_calls) ? data.tool_calls : [];
  const seenToolStages = new Set<ActivityStageId>();
  toolCalls.forEach((rawCall, idx) => {
    if (!rawCall || typeof rawCall !== 'object') return;
    const tc = rawCall as Record<string, unknown>;
    const toolName = typeof tc.tool_name === 'string' ? tc.tool_name : '';
    const stage = TOOL_TO_STAGE[toolName];
    if (!stage || seenToolStages.has(stage)) return;
    seenToolStages.add(stage);
    const tcFailed = tc.status === 'error' || tc.status === 'failed' || tc.success === false;
    steps.push(
      createActivityStep(
        `tool_${stage}`,
        stage,
        tcFailed ? 'error' : 'done',
        undefined,
        now + 2 + idx
      )
    );
  });

  if (verification?.all_tools_verified === true && toolCalls.length > 0 && !seenToolStages.has('verifying')) {
    steps.push(createActivityStep('verifying', 'verifying', 'done', undefined, now + 20));
  }

  steps.push(createActivityStep('thinking', 'thinking', finalStatus, undefined, now + 25));

  if (finalStatus === 'done') {
    steps.push(createActivityStep('preparing_answer', 'preparing_answer', 'done', undefined, now + 30));
  }

  return mergeActivitySteps([], steps);
}

/**
 * Maps a single real-time Swarm trace event into a safe, user-friendly ActivityStep.
 * Returns null for internal/unmapped events. Never exposes raw agent IDs or debug logs.
 */
export function mapSwarmTraceToActivity(
  event: Record<string, unknown>
): ActivityStep | null {
  const eventType = typeof event?.eventType === 'string' ? event.eventType : '';
  const ts =
    typeof event?.timestamp === 'string' ? Date.parse(event.timestamp) || Date.now() : Date.now();
  const meta =
    event?.metadata && typeof event.metadata === 'object'
      ? (event.metadata as Record<string, unknown>)
      : null;

  switch (eventType) {
    case 'MEMORY_RETRIEVED': {
      const count = typeof meta?.count === 'number' ? meta.count : 0;
      if (!meta?.ok || count <= 0) return null;
      return createActivityStep(
        'swarm_memory',
        'recalling_context',
        'done',
        count === 1 ? '1 saved memory referenced' : `${count} saved memories referenced`,
        ts
      );
    }
    case 'PLAN_VALIDATED':
      return createActivityStep('swarm_plan', 'planning', 'done', undefined, ts);
    case 'TASK_STARTED':
      return createActivityStep('swarm_action', 'performing_action', 'active', undefined, ts);
    case 'TASK_COMPLETED':
      return createActivityStep('swarm_action', 'performing_action', 'done', undefined, ts);
    case 'VERIFICATION_RESULT': {
      const ok = meta?.verificationStatus === 'VERIFIED';
      return createActivityStep('swarm_verify', 'verifying', ok ? 'done' : 'error', undefined, ts);
    }
    case 'RUN_CANCELLED':
      return createActivityStep('swarm_action', 'performing_action', 'cancelled', undefined, ts);
    case 'RUN_FAILED':
      return createActivityStep('swarm_action', 'performing_action', 'error', undefined, ts);
    default:
      return null;
  }
}
