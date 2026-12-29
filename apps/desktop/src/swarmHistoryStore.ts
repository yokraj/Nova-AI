import fs from 'node:fs';
import path from 'node:path';

interface SqliteStatement {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

export type PersistedSwarmRunStatus =
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'INTERRUPTED';

export type TaskRecoveryDecision =
  | 'SKIP_COMPLETED'
  | 'ELIGIBLE_READ_ONLY'
  | 'MANUAL_REVIEW_REQUIRED'
  | 'BLOCKED';

export interface PersistedSwarmTaskSummary {
  taskId: string;
  title: string;
  assignedAgentId: string;
  assignedAgentName: string;
  toolName?: string;
  dependencies: string[];
  state: string;
  errorReason?: string;
  outputSummary?: string;
  verificationStatus?: string;
  sideEffecting: boolean;
}

export interface PersistedSwarmHandoff {
  sourceTaskId: string;
  targetTaskId: string;
  fromAgentId: string;
  toAgentId: string;
  verified: boolean;
  truncated?: boolean;
}

export interface PersistedSwarmTraceEvent {
  sequence: number;
  eventId: string;
  runId: string;
  taskId?: string;
  agentId?: string;
  eventType: string;
  status: string;
  timestamp: string;
  message: string;
  metadata?: Record<string, unknown>;
}

export interface PersistedSwarmRunSummary {
  runId: string;
  swarmId?: string;
  missionId?: string;
  goal: string;
  status: PersistedSwarmRunStatus;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  durationSeconds?: number;
  tasksCompleted: number;
  totalTasks: number;
  summary?: string;
  failureReason?: string;
  recoveryStatus?: 'NONE' | 'ELIGIBLE' | 'MANUAL_REVIEW_REQUIRED' | 'RECOVERED';
}

export interface PersistedSwarmRunDetail extends PersistedSwarmRunSummary {
  executionWaves: string[][];
  tasks: PersistedSwarmTaskSummary[];
  handoffs: PersistedSwarmHandoff[];
  trace: PersistedSwarmTraceEvent[];
  corrupted?: boolean;
}

export interface TaskRecoveryEntry {
  taskId: string;
  title: string;
  toolName?: string;
  assignedAgentId: string;
  previousState: string;
  decision: TaskRecoveryDecision;
  requiresFreshApproval: boolean;
  reason: string;
}

export interface RunRecoveryAssessment {
  runId: string;
  status: PersistedSwarmRunStatus;
  canAutoRecoverReadOnly: boolean;
  requiresManualReview: boolean;
  tasks: TaskRecoveryEntry[];
  overallReason: string;
}

export interface AgentCapabilityRef {
  agentId: string;
  tools: string[];
  isAvailable: boolean;
}

export const SWARM_SCHEMA_LATEST_VERSION = 3;
export const MAX_RETAINED_RUNS = 100;
export const MAX_PERSISTED_TRACE_EVENTS = 250;
export const DEFAULT_STALE_CLAIM_THRESHOLD_MS = 5 * 60 * 1000;

export type ReconciliationOutcome =
  | 'CONFIRMED_COMPLETED'
  | 'CONFIRMED_NOT_EXECUTED'
  | 'OUTCOME_UNKNOWN';

export interface ReconciliationEventRecord {
  id: number;
  runId: string;
  taskId: string;
  claimId: string;
  previousStatus: string;
  outcome: ReconciliationOutcome;
  newStatus: string;
  reason: string;
  evidenceRef: string;
  reconciledAt: string;
}

export interface PersistedRecoveryClaimDetail {
  runId: string;
  taskId: string;
  claimId: string;
  decision: string;
  status: string;
  claimedAt: string;
  updatedAt: string;
  isStale: boolean;
  outcomeKnown: boolean;
  unresolved: boolean;
  unresolvedReason?: string;
  lastKnownTaskState?: string;
  toolName?: string;
  assignedAgentId?: string;
  verificationStatus?: string;
  errorReason?: string;
  corrupted?: boolean;
  reconciliationHistory: ReconciliationEventRecord[];
}

export interface ReconcileClaimInput {
  runId: string;
  taskId: string;
  claimId: string;
  expectedStatus: string;
  expectedUpdatedAt: string;
  outcome: ReconciliationOutcome;
  reason: string;
  evidenceRef: string;
  confirmed: boolean;
}

const VALID_RECONCILIATION_OUTCOMES = new Set<ReconciliationOutcome>([
  'CONFIRMED_COMPLETED',
  'CONFIRMED_NOT_EXECUTED',
  'OUTCOME_UNKNOWN',
]);

const UNRESOLVED_CLAIM_STATUSES = new Set([
  'CLAIMED',
  'MANUAL_REVIEW_REQUIRED',
  'OUTCOME_UNKNOWN',
]);

const RECONCILED_TERMINAL_STATUSES = new Set([
  'COMPLETED',
  'CONFIRMED_COMPLETED',
  'CONFIRMED_NOT_EXECUTED',
]);

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const READ_ONLY_SWARM_TOOLS = new Set([
  'system.get_info',
  'system.process_list',
  'filesystem.read_file',
]);

const SIDE_EFFECTING_SWARM_TOOLS = new Set([
  'filesystem.create_directory',
  'filesystem.create_file',
  'filesystem.write_file',
]);

const SENSITIVE_KEY_RE =
  /token|secret|password|authorization|api.?key|jwt|cookie|credential|sessiontoken|approvaltoken/i;
const JWT_LIKE_RE = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const APPROVAL_TOKEN_RE = /nbappr_v1\.[A-Za-z0-9_-]+\.[a-fA-F0-9]+/g;

export function redactForPersistenceString(input: string, maxLen = 400): string {
  const scrubbed = input
    .replace(JWT_LIKE_RE, '[REDACTED_JWT]')
    .replace(APPROVAL_TOKEN_RE, '[REDACTED_APPROVAL_TOKEN]');
  return scrubbed.length > maxLen ? `${scrubbed.slice(0, Math.max(0, maxLen - 3))}...` : scrubbed;
}

export function redactForPersistenceValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactForPersistenceString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= 4) return '[TRUNCATED]';
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => redactForPersistenceValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 30)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : redactForPersistenceValue(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

export function isSideEffectingTool(toolName?: string): boolean {
  if (!toolName) return false;
  if (READ_ONLY_SWARM_TOOLS.has(toolName)) return false;
  if (SIDE_EFFECTING_SWARM_TOOLS.has(toolName)) return true;
  // Fail closed: unknown tools are treated as side-effecting
  return true;
}

export function resolveDefaultNovaDbPath(): string {
  return path.resolve(__dirname, '../../../data/nova_ai.db');
}

function loadDatabaseSyncConstructor(): (new (filePath: string) => SqliteDatabase) | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('node:sqlite') as { DatabaseSync?: new (filePath: string) => SqliteDatabase };
    return typeof mod?.DatabaseSync === 'function' ? mod.DatabaseSync : null;
  } catch {
    return null;
  }
}

function safeJsonParse<T>(raw: unknown, fallback: T): { value: T; corrupted: boolean } {
  if (raw === null || raw === undefined || raw === '') {
    return { value: fallback, corrupted: false };
  }
  if (typeof raw !== 'string') {
    return { value: fallback, corrupted: true };
  }
  try {
    return { value: JSON.parse(raw) as T, corrupted: false };
  } catch {
    return { value: fallback, corrupted: true };
  }
}

/**
 * Pure, fail-closed recovery evaluator for persisted Swarm runs.
 * Never treats persisted state as authorization, never replays completed tasks,
 * and never auto-replays side-effecting or unknown tasks.
 */
export function assessRunRecovery(
  run: PersistedSwarmRunDetail,
  roster: AgentCapabilityRef[],
  options?: {
    claimStatusByTaskId?: Record<string, string>;
    expectedToolByTaskId?: Record<string, string>;
  }
): RunRecoveryAssessment {
  if (run.corrupted || !Array.isArray(run.tasks) || run.tasks.length === 0) {
    return {
      runId: run.runId,
      status: run.status,
      canAutoRecoverReadOnly: false,
      requiresManualReview: true,
      tasks: [],
      overallReason: 'CORRUPTED_OR_INCOMPLETE_RECORD',
    };
  }

  const agentById = new Map(roster.map((a) => [a.agentId, a]));
  const taskById = new Map<string, PersistedSwarmTaskSummary>();
  for (const t of run.tasks) {
    if (!t || typeof t !== 'object' || typeof t.taskId !== 'string' || !t.taskId.trim()) {
      return {
        runId: run.runId,
        status: run.status,
        canAutoRecoverReadOnly: false,
        requiresManualReview: true,
        tasks: [],
        overallReason: 'CORRUPTED_OR_INCOMPLETE_RECORD',
      };
    }
    if (taskById.has(t.taskId) || DANGEROUS_KEYS.has(t.taskId)) {
      return {
        runId: run.runId,
        status: run.status,
        canAutoRecoverReadOnly: false,
        requiresManualReview: true,
        tasks: [],
        overallReason: 'CORRUPTED_OR_INCOMPLETE_RECORD',
      };
    }
    taskById.set(t.taskId, t);
  }
  const entries: TaskRecoveryEntry[] = [];
  let hasEligibleReadOnly = false;
  let hasManualReview = false;

  const claimMap = options?.claimStatusByTaskId ?? {};
  const expectedToolMap = options?.expectedToolByTaskId ?? {};

  for (const task of run.tasks) {
    const claimStatus = claimMap[task.taskId];
    if (task.state === 'COMPLETED' || claimStatus === 'COMPLETED' || claimStatus === 'CONFIRMED_COMPLETED') {
      entries.push({
        taskId: task.taskId,
        title: task.title,
        toolName: task.toolName,
        assignedAgentId: task.assignedAgentId,
        previousState: task.state,
        decision: 'SKIP_COMPLETED',
        requiresFreshApproval: false,
        reason:
          claimStatus === 'CONFIRMED_COMPLETED'
            ? 'RECONCILED_COMPLETED_NO_REPLAY'
            : 'ALREADY_COMPLETED_NO_REPLAY',
      });
      continue;
    }

    if (
      claimStatus === 'CLAIMED' ||
      claimStatus === 'OUTCOME_UNKNOWN' ||
      claimStatus === 'MANUAL_REVIEW_REQUIRED'
    ) {
      entries.push({
        taskId: task.taskId,
        title: task.title,
        toolName: task.toolName,
        assignedAgentId: task.assignedAgentId,
        previousState: task.state,
        decision: 'MANUAL_REVIEW_REQUIRED',
        requiresFreshApproval: true,
        reason: `UNRESOLVED_CLAIM:${claimStatus}`,
      });
      hasManualReview = true;
      continue;
    }

    // Tampered persisted toolName mismatch check
    if (
      Object.prototype.hasOwnProperty.call(expectedToolMap, task.taskId) &&
      expectedToolMap[task.taskId] !== task.toolName
    ) {
      entries.push({
        taskId: task.taskId,
        title: task.title,
        toolName: task.toolName,
        assignedAgentId: task.assignedAgentId,
        previousState: task.state,
        decision: 'BLOCKED',
        requiresFreshApproval: true,
        reason: 'PERSISTED_TASK_TAMPERING_DETECTED',
      });
      hasManualReview = true;
      continue;
    }

    const sideEffect = task.sideEffecting || isSideEffectingTool(task.toolName);
    const agent = agentById.get(task.assignedAgentId);

    if (!agent || !agent.isAvailable) {
      entries.push({
        taskId: task.taskId,
        title: task.title,
        toolName: task.toolName,
        assignedAgentId: task.assignedAgentId,
        previousState: task.state,
        decision: 'BLOCKED',
        requiresFreshApproval: sideEffect,
        reason: 'AGENT_UNAVAILABLE',
      });
      hasManualReview = true;
      continue;
    }

    if (task.toolName && !agent.tools.includes(task.toolName)) {
      entries.push({
        taskId: task.taskId,
        title: task.title,
        toolName: task.toolName,
        assignedAgentId: task.assignedAgentId,
        previousState: task.state,
        decision: 'BLOCKED',
        requiresFreshApproval: sideEffect,
        reason: 'MISSING_AGENT_CAPABILITY',
      });
      hasManualReview = true;
      continue;
    }

    const missingDep = (task.dependencies || []).find((depId) => !taskById.has(depId));
    if (missingDep) {
      entries.push({
        taskId: task.taskId,
        title: task.title,
        toolName: task.toolName,
        assignedAgentId: task.assignedAgentId,
        previousState: task.state,
        decision: 'BLOCKED',
        requiresFreshApproval: sideEffect,
        reason: `INVALID_DEPENDENCY:${missingDep}`,
      });
      hasManualReview = true;
      continue;
    }

    if (sideEffect) {
      entries.push({
        taskId: task.taskId,
        title: task.title,
        toolName: task.toolName,
        assignedAgentId: task.assignedAgentId,
        previousState: task.state,
        decision: 'MANUAL_REVIEW_REQUIRED',
        requiresFreshApproval: true,
        reason: 'SIDE_EFFECTING_OUTCOME_UNCERTAIN',
      });
      hasManualReview = true;
      continue;
    }

    if (!task.toolName || READ_ONLY_SWARM_TOOLS.has(task.toolName)) {
      entries.push({
        taskId: task.taskId,
        title: task.title,
        toolName: task.toolName,
        assignedAgentId: task.assignedAgentId,
        previousState: task.state,
        decision: 'ELIGIBLE_READ_ONLY',
        requiresFreshApproval: false,
        reason: 'READ_ONLY_SAFE_TO_RERUN',
      });
      hasEligibleReadOnly = true;
      continue;
    }

    entries.push({
      taskId: task.taskId,
      title: task.title,
      toolName: task.toolName,
      assignedAgentId: task.assignedAgentId,
      previousState: task.state,
      decision: 'MANUAL_REVIEW_REQUIRED',
      requiresFreshApproval: true,
      reason: 'UNKNOWN_TOOL_REQUIRES_REVIEW',
    });
    hasManualReview = true;
  }

  return {
    runId: run.runId,
    status: run.status,
    canAutoRecoverReadOnly: hasEligibleReadOnly,
    requiresManualReview: hasManualReview,
    tasks: entries,
    overallReason: hasManualReview
      ? 'MANUAL_REVIEW_REQUIRED'
      : hasEligibleReadOnly
        ? 'ELIGIBLE_READ_ONLY_TASKS_AVAILABLE'
        : 'NO_INCOMPLETE_TASKS',
  };
}

/**
 * Durable Swarm execution history store backed by the existing Nova SQLite database (`data/nova_ai.db`).
 * Never introduces a second database. Degrades gracefully if SQLite is unavailable.
 */
export class SwarmHistoryStore {
  private readonly dbPath: string;
  private db: SqliteDatabase | null = null;
  private available = false;
  private initError: string | null = null;
  private readonly maxRetainedRuns: number;
  private readonly maxTraceEvents: number;

  constructor(options?: {
    dbPath?: string;
    maxRetainedRuns?: number;
    maxTraceEvents?: number;
    autoInit?: boolean;
  }) {
    this.dbPath = options?.dbPath ?? resolveDefaultNovaDbPath();
    this.maxRetainedRuns = Math.max(1, options?.maxRetainedRuns ?? MAX_RETAINED_RUNS);
    this.maxTraceEvents = Math.max(1, options?.maxTraceEvents ?? MAX_PERSISTED_TRACE_EVENTS);
    if (options?.autoInit !== false) {
      this.init();
    }
  }

  isAvailable(): boolean {
    return this.available && this.db !== null;
  }

  getInitError(): string | null {
    return this.initError;
  }

  getDbPath(): string {
    return this.dbPath;
  }

  init(): boolean {
    try {
      const DatabaseSync = loadDatabaseSyncConstructor();
      if (!DatabaseSync) {
        this.initError = 'NODE_SQLITE_UNAVAILABLE';
        this.available = false;
        return false;
      }
      const dir = path.dirname(this.dbPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      this.db = new DatabaseSync(this.dbPath);
      this.db.exec('PRAGMA foreign_keys = ON;');
      this.db.exec('PRAGMA busy_timeout = 5000;');
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.applyMigrations();
      this.available = true;
      this.initError = null;
      return true;
    } catch (err) {
      this.initError = err instanceof Error ? err.message : 'SQLITE_INIT_FAILED';
      this.available = false;
      this.db = null;
      return false;
    }
  }

  private withTransaction<T>(fn: (db: SqliteDatabase) => T): T {
    if (!this.db) throw new Error('DB_UNAVAILABLE');
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn(this.db);
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  getSchemaVersion(): number {
    if (!this.db) return 0;
    try {
      const row = this.db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='swarm_schema_migrations'")
        .get();
      if (!row) return 0;
      const ver = this.db
        .prepare('SELECT MAX(version) as version FROM swarm_schema_migrations')
        .get();
      return typeof ver?.version === 'number' ? ver.version : 0;
    } catch {
      return 0;
    }
  }

  applyMigrations(): void {
    this.withTransaction((db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS swarm_schema_migrations (
          version INTEGER PRIMARY KEY,
          applied_at TEXT NOT NULL
        );
      `);
      const current = this.getSchemaVersion();
      if (current < 1) {
        db.exec(`
          CREATE TABLE IF NOT EXISTS swarm_runs (
            run_id TEXT PRIMARY KEY,
            swarm_id TEXT,
            mission_id TEXT,
            goal TEXT NOT NULL,
            status TEXT NOT NULL,
            created_at TEXT NOT NULL,
            started_at TEXT,
            completed_at TEXT,
            duration_seconds REAL,
            tasks_completed INTEGER NOT NULL DEFAULT 0,
            total_tasks INTEGER NOT NULL DEFAULT 0,
            execution_waves_json TEXT,
            tasks_json TEXT,
            handoffs_json TEXT,
            summary TEXT,
            failure_reason TEXT,
            recovery_status TEXT NOT NULL DEFAULT 'NONE'
          );

          CREATE INDEX IF NOT EXISTS idx_swarm_runs_created_at
            ON swarm_runs(created_at DESC);

          CREATE INDEX IF NOT EXISTS idx_swarm_runs_status
            ON swarm_runs(status);

          CREATE TABLE IF NOT EXISTS swarm_run_trace (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            run_id TEXT NOT NULL,
            sequence INTEGER NOT NULL,
            event_id TEXT NOT NULL,
            task_id TEXT,
            agent_id TEXT,
            event_type TEXT NOT NULL,
            status TEXT NOT NULL,
            timestamp TEXT NOT NULL,
            message TEXT NOT NULL,
            metadata_json TEXT,
            FOREIGN KEY(run_id) REFERENCES swarm_runs(run_id) ON DELETE CASCADE
          );

          CREATE INDEX IF NOT EXISTS idx_swarm_run_trace_run_seq
            ON swarm_run_trace(run_id, sequence);
        `);
        db.prepare(
          'INSERT OR REPLACE INTO swarm_schema_migrations (version, applied_at) VALUES (?, ?)'
        ).run(1, new Date().toISOString());
      }
      if (current < 2) {
        db.exec(`
          CREATE TABLE IF NOT EXISTS swarm_recovery_claims (
            run_id TEXT NOT NULL,
            task_id TEXT NOT NULL,
            claim_id TEXT NOT NULL,
            decision TEXT NOT NULL,
            status TEXT NOT NULL,
            claimed_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (run_id, task_id),
            FOREIGN KEY(run_id) REFERENCES swarm_runs(run_id) ON DELETE CASCADE
          );
        `);
        db.prepare(
          'INSERT OR REPLACE INTO swarm_schema_migrations (version, applied_at) VALUES (?, ?)'
        ).run(2, new Date().toISOString());
      }
      if (current < 3) {
        db.exec(`
          CREATE TABLE IF NOT EXISTS swarm_reconciliation_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            run_id TEXT NOT NULL,
            task_id TEXT NOT NULL,
            claim_id TEXT NOT NULL,
            previous_status TEXT NOT NULL,
            outcome TEXT NOT NULL,
            new_status TEXT NOT NULL,
            reason TEXT NOT NULL,
            evidence_ref TEXT NOT NULL,
            reconciled_at TEXT NOT NULL,
            FOREIGN KEY(run_id) REFERENCES swarm_runs(run_id) ON DELETE CASCADE
          );

          CREATE INDEX IF NOT EXISTS idx_swarm_reconcil_run_task
            ON swarm_reconciliation_events(run_id, task_id, id DESC);
        `);
        db.prepare(
          'INSERT OR REPLACE INTO swarm_schema_migrations (version, applied_at) VALUES (?, ?)'
        ).run(3, new Date().toISOString());
      }
    });
  }

  rollbackMigration(targetVersion: number): { ok: boolean; version: number; error?: string } {
    if (!this.isAvailable() || !this.db) {
      return { ok: false, version: 0, error: 'DB_UNAVAILABLE' };
    }
    try {
      this.withTransaction((db) => {
        const current = this.getSchemaVersion();
        if (current >= 3 && targetVersion < 3) {
          db.exec('DROP TABLE IF EXISTS swarm_reconciliation_events;');
          db.prepare('DELETE FROM swarm_schema_migrations WHERE version >= 3').run();
        }
        if (current >= 2 && targetVersion < 2) {
          db.exec('DROP TABLE IF EXISTS swarm_recovery_claims;');
          db.prepare('DELETE FROM swarm_schema_migrations WHERE version >= 2').run();
        }
        if (current >= 1 && targetVersion < 1) {
          db.exec('DROP TABLE IF EXISTS swarm_run_trace;');
          db.exec('DROP TABLE IF EXISTS swarm_runs;');
          db.prepare('DELETE FROM swarm_schema_migrations WHERE version >= 1').run();
        }
      });
      return { ok: true, version: this.getSchemaVersion() };
    } catch (err) {
      return {
        ok: false,
        version: this.getSchemaVersion(),
        error: err instanceof Error ? err.message : 'ROLLBACK_FAILED',
      };
    }
  }

  /**
   * Atomically claims a (runId, taskId) for recovery execution.
   * Uses SQLite PRIMARY KEY (run_id, task_id) + BEGIN IMMEDIATE to guarantee
   * at most one concurrent caller can win a claim. Fails closed on DB errors.
   */
  claimTaskForRecovery(
    runId: string,
    taskId: string,
    decision: TaskRecoveryDecision,
    claimId: string
  ): { ok: boolean; error?: string } {
    if (!this.isAvailable() || !this.db) {
      return { ok: false, error: 'DB_UNAVAILABLE' };
    }
    if (!runId || !taskId || !claimId) {
      return { ok: false, error: 'INVALID_CLAIM_INPUT' };
    }
    if (decision === 'SKIP_COMPLETED' || decision === 'BLOCKED') {
      return { ok: false, error: `DECISION_NOT_CLAIMABLE:${decision}` };
    }
    const now = new Date().toISOString();
    try {
      this.withTransaction((db) => {
        const existing = db
          .prepare('SELECT claim_id, status FROM swarm_recovery_claims WHERE run_id = ? AND task_id = ?')
          .get(runId, taskId);
        if (existing) {
          throw new Error(`RECOVERY_ALREADY_CLAIMED:${String(existing.status)}`);
        }
        db.prepare(`
          INSERT INTO swarm_recovery_claims (run_id, task_id, claim_id, decision, status, claimed_at, updated_at)
          VALUES (?, ?, ?, ?, 'CLAIMED', ?, ?)
        `).run(runId, taskId, claimId, decision, now, now);
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'RECOVERY_CLAIM_FAILED' };
    }
  }

  finalizeTaskRecoveryClaim(
    runId: string,
    taskId: string,
    claimId: string,
    status: 'COMPLETED' | 'FAILED' | 'MANUAL_REVIEW_REQUIRED' | 'CANCELLED'
  ): { ok: boolean; error?: string } {
    if (!this.isAvailable() || !this.db) {
      return { ok: false, error: 'DB_UNAVAILABLE' };
    }
    try {
      const info = this.db
        .prepare(`
          UPDATE swarm_recovery_claims
          SET status = ?, updated_at = ?
          WHERE run_id = ? AND task_id = ? AND claim_id = ?
        `)
        .run(status, new Date().toISOString(), runId, taskId, claimId);
      return info.changes > 0 ? { ok: true } : { ok: false, error: 'CLAIM_NOT_FOUND_OR_MISMATCH' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'CLAIM_FINALIZE_FAILED' };
    }
  }

  getTaskRecoveryClaim(
    runId: string,
    taskId: string
  ): { runId: string; taskId: string; claimId: string; decision: string; status: string } | null {
    if (!this.isAvailable() || !this.db) return null;
    try {
      const row = this.db
        .prepare('SELECT run_id, task_id, claim_id, decision, status FROM swarm_recovery_claims WHERE run_id = ? AND task_id = ?')
        .get(runId, taskId);
      if (!row) return null;
      return {
        runId: String(row.run_id),
        taskId: String(row.task_id),
        claimId: String(row.claim_id),
        decision: String(row.decision),
        status: String(row.status),
      };
    } catch {
      return null;
    }
  }

  /**
   * Read-only inspection of persisted recovery claims and their reconciliation history.
   * Never mutates claims and never treats age alone as safe to release.
   */
  listRecoveryClaims(options?: {
    unresolvedOnly?: boolean;
    staleThresholdMs?: number;
    nowMs?: number;
    limit?: number;
  }): PersistedRecoveryClaimDetail[] {
    if (!this.isAvailable() || !this.db) return [];
    const staleMs = Math.max(1000, options?.staleThresholdMs ?? DEFAULT_STALE_CLAIM_THRESHOLD_MS);
    const nowMs = options?.nowMs ?? Date.now();
    const limit = Math.min(Math.max(1, Math.floor(options?.limit ?? 100)), 200);
    try {
      const rows = this.db
        .prepare(`
          SELECT c.run_id, c.task_id, c.claim_id, c.decision, c.status, c.claimed_at, c.updated_at,
                 r.tasks_json
          FROM swarm_recovery_claims c
          LEFT JOIN swarm_runs r ON r.run_id = c.run_id
          ORDER BY c.updated_at DESC
          LIMIT ?
        `)
        .all(limit);

      const results: PersistedRecoveryClaimDetail[] = [];
      for (const row of rows) {
        const runId = String(row.run_id);
        const taskId = String(row.task_id);
        const status = String(row.status);
        const unresolved = UNRESOLVED_CLAIM_STATUSES.has(status);
        if (options?.unresolvedOnly && !unresolved) continue;

        const updatedAt = String(row.updated_at);
        const updatedMs = Date.parse(updatedAt);
        const isStale = unresolved && Number.isFinite(updatedMs) && nowMs - updatedMs >= staleMs;
        const outcomeKnown = RECONCILED_TERMINAL_STATUSES.has(status);

        const parsedTasks = safeJsonParse<PersistedSwarmTaskSummary[]>(row.tasks_json, []);
        const matchedTask = Array.isArray(parsedTasks.value)
          ? parsedTasks.value.find((t) => t && t.taskId === taskId)
          : undefined;

        const historyRows = this.db
          .prepare(`
            SELECT id, run_id, task_id, claim_id, previous_status, outcome, new_status, reason, evidence_ref, reconciled_at
            FROM swarm_reconciliation_events
            WHERE run_id = ? AND task_id = ?
            ORDER BY id DESC
            LIMIT 20
          `)
          .all(runId, taskId);

        const reconciliationHistory: ReconciliationEventRecord[] = historyRows.map((h) => ({
          id: Number(h.id),
          runId: String(h.run_id),
          taskId: String(h.task_id),
          claimId: String(h.claim_id),
          previousStatus: String(h.previous_status),
          outcome: String(h.outcome) as ReconciliationOutcome,
          newStatus: String(h.new_status),
          reason: String(h.reason),
          evidenceRef: String(h.evidence_ref),
          reconciledAt: String(h.reconciled_at),
        }));

        const unresolvedReason = unresolved
          ? status === 'CLAIMED'
            ? 'Claim held in CLAIMED state; execution outcome not finalized.'
            : status === 'OUTCOME_UNKNOWN'
              ? 'Marked OUTCOME_UNKNOWN; further verification required.'
              : 'Side-effecting or unverified task requires manual review.'
          : undefined;

        results.push({
          runId,
          taskId,
          claimId: String(row.claim_id),
          decision: String(row.decision),
          status,
          claimedAt: String(row.claimed_at),
          updatedAt,
          isStale,
          outcomeKnown,
          unresolved,
          unresolvedReason,
          lastKnownTaskState: matchedTask?.state,
          toolName: matchedTask?.toolName,
          assignedAgentId: matchedTask?.assignedAgentId,
          verificationStatus: matchedTask?.verificationStatus,
          errorReason: matchedTask?.errorReason
            ? redactForPersistenceString(matchedTask.errorReason, 240)
            : undefined,
          corrupted: parsedTasks.corrupted,
          reconciliationHistory,
        });
      }
      return results;
    } catch {
      return [];
    }
  }

  /**
   * Atomic manual reconciliation of an unresolved recovery claim.
   * Requires exact claimId, optimistic concurrency (expectedStatus + expectedUpdatedAt),
   * explicit confirmation, non-empty reason, and non-empty evidenceRef.
   * Never deletes claims and never triggers tool execution.
   */
  reconcileRecoveryClaim(input: ReconcileClaimInput): {
    ok: boolean;
    error?: string;
    newStatus?: string;
    updatedAt?: string;
  } {
    if (!this.isAvailable() || !this.db) {
      return { ok: false, error: 'DB_UNAVAILABLE' };
    }
    if (input.confirmed !== true) {
      return { ok: false, error: 'EXPLICIT_CONFIRMATION_REQUIRED' };
    }
    if (!VALID_RECONCILIATION_OUTCOMES.has(input.outcome)) {
      return { ok: false, error: 'INVALID_RECONCILIATION_OUTCOME' };
    }
    if (!input.runId?.trim() || !input.taskId?.trim() || !input.claimId?.trim()) {
      return { ok: false, error: 'INVALID_CLAIM_IDENTIFIER' };
    }
    if (!input.reason || !input.reason.trim()) {
      return { ok: false, error: 'REASON_REQUIRED' };
    }
    if (!input.evidenceRef || !input.evidenceRef.trim()) {
      return { ok: false, error: 'EVIDENCE_REF_REQUIRED' };
    }

    const sanitizedReason = redactForPersistenceString(input.reason.trim(), 400);
    const sanitizedEvidence = redactForPersistenceString(input.evidenceRef.trim(), 300);
    const now = new Date().toISOString();

    try {
      let updatedStatus = '';
      this.withTransaction((db) => {
        const row = db
          .prepare('SELECT claim_id, status, updated_at FROM swarm_recovery_claims WHERE run_id = ? AND task_id = ?')
          .get(input.runId, input.taskId);
        if (!row) {
          throw new Error('CLAIM_NOT_FOUND');
        }
        const currentClaimId = String(row.claim_id);
        const currentStatus = String(row.status);
        const currentUpdatedAt = String(row.updated_at);

        if (currentClaimId !== input.claimId) {
          throw new Error('CLAIM_ID_MISMATCH');
        }
        if (RECONCILED_TERMINAL_STATUSES.has(currentStatus)) {
          throw new Error(`CLAIM_ALREADY_RECONCILED:${currentStatus}`);
        }
        if (currentStatus !== input.expectedStatus || currentUpdatedAt !== input.expectedUpdatedAt) {
          throw new Error('STALE_CLAIM_STATE');
        }

        updatedStatus = input.outcome;
        const upd = db
          .prepare(`
            UPDATE swarm_recovery_claims
            SET status = ?, updated_at = ?
            WHERE run_id = ? AND task_id = ? AND claim_id = ? AND status = ? AND updated_at = ?
          `)
          .run(
            updatedStatus,
            now,
            input.runId,
            input.taskId,
            input.claimId,
            input.expectedStatus,
            input.expectedUpdatedAt
          );
        if (upd.changes !== 1) {
          throw new Error('CONCURRENT_RECONCILIATION_CONFLICT');
        }

        db.prepare(`
          INSERT INTO swarm_reconciliation_events (
            run_id, task_id, claim_id, previous_status, outcome, new_status, reason, evidence_ref, reconciled_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          input.runId,
          input.taskId,
          input.claimId,
          currentStatus,
          input.outcome,
          updatedStatus,
          sanitizedReason,
          sanitizedEvidence,
          now
        );

        // If confirmed completed, reflect COMPLETED state in run's task summary without replaying
        if (input.outcome === 'CONFIRMED_COMPLETED') {
          const runRow = db
            .prepare('SELECT tasks_json FROM swarm_runs WHERE run_id = ?')
            .get(input.runId);
          if (runRow) {
            const parsed = safeJsonParse<PersistedSwarmTaskSummary[]>(runRow.tasks_json, []);
            if (!parsed.corrupted && Array.isArray(parsed.value)) {
              let changed = false;
              const updatedTasks = parsed.value.map((t) => {
                if (t && t.taskId === input.taskId) {
                  changed = true;
                  return { ...t, state: 'COMPLETED', verificationStatus: 'RECONCILED_COMPLETED' };
                }
                return t;
              });
              if (changed) {
                const completedCount = updatedTasks.filter((t) => t?.state === 'COMPLETED').length;
                db.prepare(`
                  UPDATE swarm_runs
                  SET tasks_json = ?, tasks_completed = ?
                  WHERE run_id = ?
                `).run(JSON.stringify(updatedTasks), completedCount, input.runId);
              }
            }
          }
        }
      });

      return { ok: true, newStatus: updatedStatus, updatedAt: now };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'RECONCILIATION_FAILED',
      };
    }
  }

  checkIntegrity(): { ok: boolean; result: string } {
    if (!this.db) return { ok: false, result: 'DB_UNAVAILABLE' };
    try {
      const row = this.db.prepare('PRAGMA integrity_check').get();
      const val = String(row?.integrity_check ?? 'unknown');
      return { ok: val === 'ok', result: val };
    } catch (err) {
      return { ok: false, result: err instanceof Error ? err.message : 'INTEGRITY_ERROR' };
    }
  }

  saveRunStart(input: {
    runId: string;
    goal: string;
    createdAt?: string;
    startedAt?: string;
  }): { ok: boolean; error?: string } {
    if (!this.isAvailable()) return { ok: false, error: 'DB_UNAVAILABLE' };
    const now = new Date().toISOString();
    try {
      this.withTransaction((db) => {
        db.prepare(`
          INSERT OR REPLACE INTO swarm_runs (
            run_id, goal, status, created_at, started_at, tasks_completed, total_tasks, recovery_status
          ) VALUES (?, ?, 'RUNNING', ?, ?, 0, 0, 'NONE')
        `).run(
          input.runId,
          redactForPersistenceString(input.goal, 1000),
          input.createdAt ?? now,
          input.startedAt ?? now
        );
        this.enforceRetention(db);
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'PERSIST_START_FAILED' };
    }
  }

  finalizeRun(input: {
    runId: string;
    swarmId?: string;
    missionId?: string;
    goal: string;
    status: PersistedSwarmRunStatus;
    completedAt?: string;
    durationSeconds?: number;
    tasksCompleted: number;
    totalTasks: number;
    executionWaves?: string[][];
    tasks?: PersistedSwarmTaskSummary[];
    handoffs?: PersistedSwarmHandoff[];
    trace?: PersistedSwarmTraceEvent[];
    summary?: string;
    failureReason?: string;
    recoveryStatus?: 'NONE' | 'ELIGIBLE' | 'MANUAL_REVIEW_REQUIRED' | 'RECOVERED';
  }): { ok: boolean; error?: string } {
    if (!this.isAvailable()) return { ok: false, error: 'DB_UNAVAILABLE' };
    const now = new Date().toISOString();
    try {
      this.withTransaction((db) => {
        const sanitizedTasks = (input.tasks ?? []).slice(0, 50).map((t) => ({
          taskId: t.taskId,
          title: redactForPersistenceString(t.title, 200),
          assignedAgentId: t.assignedAgentId,
          assignedAgentName: redactForPersistenceString(t.assignedAgentName, 120),
          toolName: t.toolName,
          dependencies: Array.isArray(t.dependencies) ? t.dependencies.slice(0, 20) : [],
          state: t.state,
          errorReason: t.errorReason ? redactForPersistenceString(t.errorReason, 240) : undefined,
          outputSummary: t.outputSummary ? redactForPersistenceString(t.outputSummary, 400) : undefined,
          verificationStatus: t.verificationStatus,
          sideEffecting: isSideEffectingTool(t.toolName),
        }));

        const sanitizedHandoffs = (input.handoffs ?? []).slice(0, 100).map((h) => ({
          sourceTaskId: h.sourceTaskId,
          targetTaskId: h.targetTaskId,
          fromAgentId: h.fromAgentId,
          toAgentId: h.toAgentId,
          verified: Boolean(h.verified),
          truncated: Boolean(h.truncated),
        }));

        db.prepare(`
          INSERT INTO swarm_runs (
            run_id, swarm_id, mission_id, goal, status, created_at, started_at, completed_at,
            duration_seconds, tasks_completed, total_tasks, execution_waves_json, tasks_json,
            handoffs_json, summary, failure_reason, recovery_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(run_id) DO UPDATE SET
            swarm_id = excluded.swarm_id,
            mission_id = excluded.mission_id,
            status = excluded.status,
            completed_at = excluded.completed_at,
            duration_seconds = excluded.duration_seconds,
            tasks_completed = excluded.tasks_completed,
            total_tasks = excluded.total_tasks,
            execution_waves_json = excluded.execution_waves_json,
            tasks_json = excluded.tasks_json,
            handoffs_json = excluded.handoffs_json,
            summary = excluded.summary,
            failure_reason = excluded.failure_reason,
            recovery_status = excluded.recovery_status
        `).run(
          input.runId,
          input.swarmId ?? null,
          input.missionId ?? null,
          redactForPersistenceString(input.goal, 1000),
          input.status,
          now,
          now,
          input.completedAt ?? now,
          typeof input.durationSeconds === 'number' ? input.durationSeconds : null,
          input.tasksCompleted,
          input.totalTasks,
          JSON.stringify(input.executionWaves ?? []),
          JSON.stringify(sanitizedTasks),
          JSON.stringify(sanitizedHandoffs),
          input.summary ? redactForPersistenceString(input.summary, 600) : null,
          input.failureReason ? redactForPersistenceString(input.failureReason, 300) : null,
          input.recoveryStatus ?? 'NONE'
        );

        db.prepare('DELETE FROM swarm_run_trace WHERE run_id = ?').run(input.runId);
        const boundedTrace = (input.trace ?? []).slice(-this.maxTraceEvents);
        const insertTrace = db.prepare(`
          INSERT INTO swarm_run_trace (
            run_id, sequence, event_id, task_id, agent_id, event_type, status, timestamp, message, metadata_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const ev of boundedTrace) {
          insertTrace.run(
            input.runId,
            ev.sequence,
            ev.eventId,
            ev.taskId ?? null,
            ev.agentId ?? null,
            ev.eventType,
            ev.status,
            ev.timestamp,
            redactForPersistenceString(ev.message, 400),
            ev.metadata ? JSON.stringify(redactForPersistenceValue(ev.metadata)) : null
          );
        }

        this.enforceRetention(db);
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'PERSIST_FINALIZE_FAILED' };
    }
  }

  private enforceRetention(db: SqliteDatabase): void {
    db.prepare(`
      DELETE FROM swarm_runs
      WHERE run_id IN (
        SELECT run_id FROM swarm_runs
        ORDER BY created_at DESC, rowid DESC
        LIMIT -1 OFFSET ?
      )
    `).run(this.maxRetainedRuns);
  }

  markInterruptedRuns(roster?: AgentCapabilityRef[]): number {
    if (!this.isAvailable() || !this.db) return 0;
    try {
      const runningRows = this.db
        .prepare("SELECT run_id FROM swarm_runs WHERE status = 'RUNNING'")
        .all();
      if (runningRows.length === 0) return 0;

      const now = new Date().toISOString();
      this.withTransaction((db) => {
        for (const row of runningRows) {
          const runId = String(row.run_id);
          let recoveryStatus: 'NONE' | 'ELIGIBLE' | 'MANUAL_REVIEW_REQUIRED' = 'MANUAL_REVIEW_REQUIRED';
          if (roster) {
            const detail = this.readRunInternal(db, runId);
            if (detail) {
              const assessment = assessRunRecovery(detail, roster);
              recoveryStatus = assessment.requiresManualReview
                ? 'MANUAL_REVIEW_REQUIRED'
                : assessment.canAutoRecoverReadOnly
                  ? 'ELIGIBLE'
                  : 'NONE';
            }
          }
          db.prepare(`
            UPDATE swarm_runs
            SET status = 'INTERRUPTED',
                completed_at = ?,
                failure_reason = COALESCE(failure_reason, 'APP_INTERRUPTED'),
                recovery_status = ?
            WHERE run_id = ? AND status = 'RUNNING'
          `).run(now, recoveryStatus, runId);
        }
      });
      return runningRows.length;
    } catch {
      return 0;
    }
  }

  listRuns(options?: { limit?: number; status?: string }): PersistedSwarmRunSummary[] {
    if (!this.isAvailable() || !this.db) return [];
    const limit = Math.min(Math.max(1, Math.floor(options?.limit ?? 50)), this.maxRetainedRuns);
    const statusFilter = options?.status && options.status !== 'ALL' ? options.status : null;
    try {
      const rows = statusFilter
        ? this.db
            .prepare(`
              SELECT run_id, swarm_id, mission_id, goal, status, created_at, started_at, completed_at,
                     duration_seconds, tasks_completed, total_tasks, summary, failure_reason, recovery_status
              FROM swarm_runs
              WHERE status = ?
              ORDER BY created_at DESC, rowid DESC
              LIMIT ?
            `)
            .all(statusFilter, limit)
        : this.db
            .prepare(`
              SELECT run_id, swarm_id, mission_id, goal, status, created_at, started_at, completed_at,
                     duration_seconds, tasks_completed, total_tasks, summary, failure_reason, recovery_status
              FROM swarm_runs
              ORDER BY created_at DESC, rowid DESC
              LIMIT ?
            `)
            .all(limit);

      return rows.map((r) => ({
        runId: String(r.run_id),
        swarmId: r.swarm_id ? String(r.swarm_id) : undefined,
        missionId: r.mission_id ? String(r.mission_id) : undefined,
        goal: String(r.goal),
        status: String(r.status) as PersistedSwarmRunStatus,
        createdAt: String(r.created_at),
        startedAt: r.started_at ? String(r.started_at) : undefined,
        completedAt: r.completed_at ? String(r.completed_at) : undefined,
        durationSeconds: typeof r.duration_seconds === 'number' ? r.duration_seconds : undefined,
        tasksCompleted: Number(r.tasks_completed ?? 0),
        totalTasks: Number(r.total_tasks ?? 0),
        summary: r.summary ? String(r.summary) : undefined,
        failureReason: r.failure_reason ? String(r.failure_reason) : undefined,
        recoveryStatus: (r.recovery_status ? String(r.recovery_status) : 'NONE') as PersistedSwarmRunSummary['recoveryStatus'],
      }));
    } catch {
      return [];
    }
  }

  private readRunInternal(db: SqliteDatabase, runId: string): PersistedSwarmRunDetail | null {
    const r = db
      .prepare('SELECT * FROM swarm_runs WHERE run_id = ?')
      .get(runId);
    if (!r) return null;

    const wavesParsed = safeJsonParse<string[][]>(r.execution_waves_json, []);
    const tasksParsed = safeJsonParse<PersistedSwarmTaskSummary[]>(r.tasks_json, []);
    const handoffsParsed = safeJsonParse<PersistedSwarmHandoff[]>(r.handoffs_json, []);
    const corrupted = wavesParsed.corrupted || tasksParsed.corrupted || handoffsParsed.corrupted;

    const traceRows = db
      .prepare(`
        SELECT sequence, event_id, run_id, task_id, agent_id, event_type, status, timestamp, message, metadata_json
        FROM swarm_run_trace
        WHERE run_id = ?
        ORDER BY sequence ASC
        LIMIT ?
      `)
      .all(runId, this.maxTraceEvents);

    const trace: PersistedSwarmTraceEvent[] = traceRows.map((tr) => {
      const metaParsed = safeJsonParse<Record<string, unknown> | undefined>(tr.metadata_json, undefined);
      return {
        sequence: Number(tr.sequence),
        eventId: String(tr.event_id),
        runId: String(tr.run_id),
        taskId: tr.task_id ? String(tr.task_id) : undefined,
        agentId: tr.agent_id ? String(tr.agent_id) : undefined,
        eventType: String(tr.event_type),
        status: String(tr.status),
        timestamp: String(tr.timestamp),
        message: String(tr.message),
        metadata: metaParsed.value,
      };
    });

    return {
      runId: String(r.run_id),
      swarmId: r.swarm_id ? String(r.swarm_id) : undefined,
      missionId: r.mission_id ? String(r.mission_id) : undefined,
      goal: String(r.goal),
      status: String(r.status) as PersistedSwarmRunStatus,
      createdAt: String(r.created_at),
      startedAt: r.started_at ? String(r.started_at) : undefined,
      completedAt: r.completed_at ? String(r.completed_at) : undefined,
      durationSeconds: typeof r.duration_seconds === 'number' ? r.duration_seconds : undefined,
      tasksCompleted: Number(r.tasks_completed ?? 0),
      totalTasks: Number(r.total_tasks ?? 0),
      summary: r.summary ? String(r.summary) : undefined,
      failureReason: r.failure_reason ? String(r.failure_reason) : undefined,
      recoveryStatus: (r.recovery_status ? String(r.recovery_status) : 'NONE') as PersistedSwarmRunSummary['recoveryStatus'],
      executionWaves: Array.isArray(wavesParsed.value) ? wavesParsed.value : [],
      tasks: Array.isArray(tasksParsed.value) ? tasksParsed.value : [],
      handoffs: Array.isArray(handoffsParsed.value) ? handoffsParsed.value : [],
      trace,
      corrupted,
    };
  }

  getRun(runId: string): PersistedSwarmRunDetail | null {
    if (!this.isAvailable() || !this.db || !runId) return null;
    try {
      return this.readRunInternal(this.db, runId);
    } catch {
      return null;
    }
  }

  /**
   * Fresh read-only recovery assessment incorporating live claim/reconciliation state
   * from `swarm_recovery_claims`. Persisted state never authorizes execution directly.
   */
  assessRunRecoveryWithClaims(
    runId: string,
    roster: AgentCapabilityRef[],
    options?: { expectedToolByTaskId?: Record<string, string> }
  ): RunRecoveryAssessment | null {
    if (!this.isAvailable() || !this.db || !runId) return null;
    const run = this.getRun(runId);
    if (!run) return null;
    const claimStatusByTaskId: Record<string, string> = {};
    try {
      const rows = this.db
        .prepare('SELECT task_id, status FROM swarm_recovery_claims WHERE run_id = ?')
        .all(runId);
      for (const row of rows) {
        claimStatusByTaskId[String(row.task_id)] = String(row.status);
      }
    } catch {
      return {
        runId,
        status: run.status,
        canAutoRecoverReadOnly: false,
        requiresManualReview: true,
        tasks: [],
        overallReason: 'CLAIM_STATE_UNAVAILABLE',
      };
    }
    return assessRunRecovery(run, roster, {
      claimStatusByTaskId,
      expectedToolByTaskId: options?.expectedToolByTaskId,
    });
  }

  dispose(): void {
    try {
      this.db?.close();
    } catch {
      // ignore close errors
    } finally {
      this.db = null;
      this.available = false;
    }
  }
}
