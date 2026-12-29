import crypto from 'node:crypto';

export interface SwarmApprovalRequestPayload {
  runId: string;
  taskId: string;
  title: string;
  toolName: string;
  toolArguments: Record<string, unknown>;
  argsHash: string;
  reason: string;
  agentId: string;
  agentName: string;
  expiresAtMs: number;
}

export interface SwarmApprovalDecisionResult {
  ok: boolean;
  error?: string;
}

interface PendingApprovalRecord {
  request: SwarmApprovalRequestPayload;
  consumed: boolean;
  resolve: (approved: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function computeCanonicalArgsHash(
  toolName: string,
  args: Record<string, unknown>
): string {
  const sortedKeys = Object.keys(args || {}).sort();
  const normalized: Record<string, unknown> = {};
  for (const k of sortedKeys) normalized[k] = args[k];
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ toolName, args: normalized }), 'utf8')
    .digest('hex');
}

/**
 * Trusted main-process Swarm approval & run-state broker.
 * Never exposes session secrets, approval signing secrets, or raw tokens to the renderer.
 */
export function buildApprovalIdentity(
  runId: string,
  taskId: string,
  argsHash: string
): string {
  return `${runId}:${taskId}:${argsHash}`;
}

/**
 * Single-use, expiring ledger of user-approved tasks bound to exact runId:taskId:argsHash.
 * Prevents cross-task, cross-run, modified-argument, and parallel same-tool approval collisions.
 */
export class ApprovedTaskLedger {
  private entries = new Map<string, number>();

  record(runId: string, taskId: string, argsHash: string, ttlMs: number = 60_000): void {
    if (!runId || !taskId || !argsHash) return;
    this.entries.set(buildApprovalIdentity(runId, taskId, argsHash), Date.now() + ttlMs);
  }

  consume(runId: string, taskId: string, argsHash: string, nowMs: number = Date.now()): boolean {
    if (!runId || !taskId || !argsHash) return false;
    const key = buildApprovalIdentity(runId, taskId, argsHash);
    const expiresAtMs = this.entries.get(key);
    if (expiresAtMs === undefined) return false;
    // Always delete on lookup attempt (strict single-use semantics)
    this.entries.delete(key);
    return expiresAtMs > nowMs;
  }

  clear(): void {
    this.entries.clear();
  }
}

export class SwarmApprovalBroker {
  private activeRunId: string | null = null;
  private activeGoal: string | null = null;
  private status: 'IDLE' | 'RUNNING' | 'CANCELLED' | 'COMPLETED' | 'FAILED' = 'IDLE';
  private pending = new Map<string, PendingApprovalRecord>();

  startRun(goal: string): { ok: boolean; runId?: string; error?: string } {
    const trimmed = typeof goal === 'string' ? goal.trim() : '';
    if (!trimmed) return { ok: false, error: 'Goal must be a non-empty string.' };
    if (this.status === 'RUNNING') {
      return { ok: false, error: 'A Swarm run is already active.' };
    }
    this.activeRunId = `srun_${crypto.randomBytes(8).toString('hex')}`;
    this.activeGoal = trimmed;
    this.status = 'RUNNING';
    return { ok: true, runId: this.activeRunId };
  }

  getState() {
    return {
      runId: this.activeRunId,
      goal: this.activeGoal,
      status: this.status,
      pendingApprovals: Array.from(this.pending.values())
        .filter((r) => !r.consumed)
        .map((r) => r.request),
    };
  }

  requestApproval(
    params: Omit<SwarmApprovalRequestPayload, 'argsHash' | 'expiresAtMs'>,
    timeoutMs: number = 60_000
  ): Promise<boolean> {
    if (!this.activeRunId || params.runId !== this.activeRunId || this.status !== 'RUNNING') {
      return Promise.resolve(false);
    }
    const argsHash = computeCanonicalArgsHash(params.toolName, params.toolArguments);
    const key = `${params.runId}:${params.taskId}`;
    const existing = this.pending.get(key);
    if (existing && !existing.consumed) {
      // Fail closed: prevent duplicate approval requests and timer leaks for the same run/task
      return Promise.resolve(false);
    }
    const request: SwarmApprovalRequestPayload = {
      ...params,
      argsHash,
      expiresAtMs: Date.now() + timeoutMs,
    };

    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        const rec = this.pending.get(key);
        if (rec && !rec.consumed) {
          rec.consumed = true;
          this.pending.delete(key);
          resolve(false);
        }
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      this.pending.set(key, {
        request,
        consumed: false,
        resolve,
        timer,
      });
    });
  }

  submitDecision(params: {
    runId: string;
    taskId: string;
    argsHash: string;
    approved: boolean;
  }): SwarmApprovalDecisionResult {
    if (!this.activeRunId || params.runId !== this.activeRunId) {
      return { ok: false, error: 'STALE_OR_UNKNOWN_RUN' };
    }
    const key = `${params.runId}:${params.taskId}`;
    const rec = this.pending.get(key);
    if (!rec) {
      return { ok: false, error: 'UNKNOWN_OR_HANDLED_APPROVAL' };
    }
    if (rec.consumed) {
      return { ok: false, error: 'APPROVAL_REPLAYED' };
    }
    if (Date.now() > rec.request.expiresAtMs) {
      clearTimeout(rec.timer);
      rec.consumed = true;
      this.pending.delete(key);
      rec.resolve(false);
      return { ok: false, error: 'APPROVAL_EXPIRED' };
    }
    if (params.argsHash !== rec.request.argsHash) {
      return { ok: false, error: 'APPROVAL_ARGS_MISMATCH' };
    }

    clearTimeout(rec.timer);
    rec.consumed = true;
    this.pending.delete(key);
    rec.resolve(Boolean(params.approved));
    return { ok: true };
  }

  cancelRun(runId?: string): { ok: boolean } {
    if (runId && this.activeRunId && runId !== this.activeRunId) {
      return { ok: false };
    }
    this.status = 'CANCELLED';
    for (const [key, rec] of this.pending.entries()) {
      clearTimeout(rec.timer);
      if (!rec.consumed) {
        rec.consumed = true;
        rec.resolve(false);
      }
      this.pending.delete(key);
    }
    return { ok: true };
  }

  finishRun(status: 'COMPLETED' | 'FAILED' | 'CANCELLED', expectedRunId?: string): void {
    if (expectedRunId && this.activeRunId && expectedRunId !== this.activeRunId) {
      return;
    }
    this.status = status;
    for (const [key, rec] of this.pending.entries()) {
      clearTimeout(rec.timer);
      if (!rec.consumed) {
        rec.consumed = true;
        rec.resolve(false);
      }
      this.pending.delete(key);
    }
  }

  dispose(): void {
    this.cancelRun();
  }
}
