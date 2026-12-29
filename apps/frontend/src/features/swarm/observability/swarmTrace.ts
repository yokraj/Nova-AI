import { SwarmStatus } from '../types/swarm';

export type SwarmTraceEventType =
  | 'RUN_CREATED'
  | 'RUN_STARTED'
  | 'RUN_COMPLETED'
  | 'RUN_FAILED'
  | 'RUN_CANCELLED'
  | 'PLAN_VALIDATED'
  | 'PLAN_INVALID'
  | 'PLAN_FALLBACK'
  | 'EXECUTION_WAVE_STARTED'
  | 'TASK_QUEUED'
  | 'TASK_STARTED'
  | 'TASK_COMPLETED'
  | 'TASK_FAILED'
  | 'TASK_CANCELLED'
  | 'TASK_TIMEOUT'
  | 'TASK_BLOCKED'
  | 'AGENT_ASSIGNED'
  | 'AGENT_HANDOFF'
  | 'APPROVAL_REQUESTED'
  | 'APPROVAL_APPROVED'
  | 'APPROVAL_REJECTED'
  | 'APPROVAL_TIMEOUT'
  | 'TASK_RETRY'
  | 'TASK_RETRY_EXHAUSTED'
  | 'VERIFICATION_RESULT'
  | 'MEMORY_RETRIEVED';

export interface SwarmTraceEvent {
  sequence: number;
  eventId: string;
  runId: string;
  taskId?: string;
  agentId?: string;
  eventType: SwarmTraceEventType;
  timestamp: string;
  status: SwarmStatus | 'INFO';
  message: string;
  metadata?: Record<string, unknown>;
}

const RUN_TERMINAL_TYPES = new Set<SwarmTraceEventType>([
  'RUN_COMPLETED',
  'RUN_FAILED',
  'RUN_CANCELLED',
]);

const TASK_TERMINAL_TYPES = new Set<SwarmTraceEventType>([
  'TASK_COMPLETED',
  'TASK_FAILED',
  'TASK_CANCELLED',
  'TASK_TIMEOUT',
  'TASK_BLOCKED',
]);

const SENSITIVE_KEY_RE =
  /token|secret|password|authorization|api.?key|jwt|cookie|credential|sessiontoken|approvaltoken/i;
const JWT_LIKE_RE = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const APPROVAL_TOKEN_RE = /nbappr_v1\.[A-Za-z0-9_-]+\.[a-fA-F0-9]+/g;

const DEFAULT_MAX_EVENTS = 500;
const MAX_ALLOWED_EVENTS = 2000;
const MAX_STRING_LEN = 300;
const MAX_REDACT_DEPTH = 4;

export function redactTraceString(input: string): string {
  const redacted = input
    .replace(JWT_LIKE_RE, '[REDACTED_JWT]')
    .replace(APPROVAL_TOKEN_RE, '[REDACTED_APPROVAL_TOKEN]');
  return redacted.length > MAX_STRING_LEN
    ? `${redacted.slice(0, MAX_STRING_LEN - 3)}...`
    : redacted;
}

export function redactTraceValue(value: unknown, depth: number = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactTraceString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= MAX_REDACT_DEPTH) return '[TRUNCATED]';
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactTraceValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 30)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : redactTraceValue(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

/**
 * Bounded, secret-redacted, ordered execution trace collector for a single Swarm run.
 * Prevents duplicate or contradictory terminal events at both run and task scope.
 */
export class SwarmTraceCollector {
  private readonly runId: string;
  private readonly maxEvents: number;
  private events: SwarmTraceEvent[] = [];
  private sequence = 0;
  private droppedCount = 0;
  private runTerminated = false;
  private terminatedTasks = new Set<string>();
  private readonly onEvent?: (event: SwarmTraceEvent) => void;

  constructor(
    runId: string,
    maxEvents: number = DEFAULT_MAX_EVENTS,
    onEvent?: (event: SwarmTraceEvent) => void
  ) {
    this.runId = runId;
    this.maxEvents = Math.min(Math.max(1, Math.floor(maxEvents)), MAX_ALLOWED_EVENTS);
    this.onEvent = onEvent;
  }

  record(input: {
    eventType: SwarmTraceEventType;
    status: SwarmStatus | 'INFO';
    message: string;
    taskId?: string;
    agentId?: string;
    metadata?: Record<string, unknown>;
  }): SwarmTraceEvent | null {
    if (RUN_TERMINAL_TYPES.has(input.eventType)) {
      if (this.runTerminated) return null;
      this.runTerminated = true;
    }

    if (input.taskId && TASK_TERMINAL_TYPES.has(input.eventType)) {
      if (this.terminatedTasks.has(input.taskId)) return null;
      this.terminatedTasks.add(input.taskId);
    }

    this.sequence += 1;
    const evt: SwarmTraceEvent = {
      sequence: this.sequence,
      eventId: `tr-${this.runId}-${this.sequence}`,
      runId: this.runId,
      taskId: input.taskId,
      agentId: input.agentId,
      eventType: input.eventType,
      timestamp: new Date().toISOString(),
      status: input.status,
      message: redactTraceString(input.message),
      metadata: input.metadata
        ? (redactTraceValue(input.metadata) as Record<string, unknown>)
        : undefined,
    };

    if (this.events.length >= this.maxEvents) {
      this.events.shift();
      this.droppedCount += 1;
    }
    this.events.push(evt);
    if (this.onEvent) {
      try {
        this.onEvent({ ...evt });
      } catch {
        // Subscriber errors must never disrupt Swarm execution
      }
    }
    return evt;
  }

  getEvents(): SwarmTraceEvent[] {
    return this.events.map((e) => ({ ...e }));
  }

  getDroppedCount(): number {
    return this.droppedCount;
  }
}
