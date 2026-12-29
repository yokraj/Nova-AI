import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assessRunRecovery,
  SwarmHistoryStore,
} from './swarmHistoryStore';

function makeTempDbPath(): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-swarm-v135-'));
  return { dir, dbPath: path.join(dir, 'test_nova.db') };
}

const TEST_ROSTER = [
  { agentId: 'agent-arch-01', tools: ['system.get_info', 'filesystem.read_file'], isAvailable: true },
  { agentId: 'agent-sec-02', tools: ['system.process_list', 'filesystem.read_file'], isAvailable: true },
  { agentId: 'agent-qa-03', tools: ['filesystem.read_file'], isAvailable: true },
  { agentId: 'agent-ops-04', tools: ['filesystem.create_directory', 'filesystem.write_file'], isAvailable: true },
];

test('V1.3.5/V1.3.6 SwarmHistoryStore migrates v0->v3, checks integrity, and rolls back v3->v2->v1->v0 cleanly', () => {
  const { dir, dbPath } = makeTempDbPath();
  const store = new SwarmHistoryStore({ dbPath });
  try {
    assert.equal(store.isAvailable(), true);
    assert.equal(store.getSchemaVersion(), 3);
    assert.equal(store.checkIntegrity().ok, true);

    const rb2 = store.rollbackMigration(2);
    assert.equal(rb2.ok, true);
    assert.equal(rb2.version, 2);

    const rb1 = store.rollbackMigration(1);
    assert.equal(rb1.ok, true);
    assert.equal(rb1.version, 1);

    const rb0 = store.rollbackMigration(0);
    assert.equal(rb0.ok, true);
    assert.equal(rb0.version, 0);

    // Re-apply migrations cleanly
    store.applyMigrations();
    assert.equal(store.getSchemaVersion(), 3);
    assert.equal(store.checkIntegrity().ok, true);
  } finally {
    store.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V1.3.5 persists runs/traces with secret redaction, retention cap, and status filtering', () => {
  const { dir, dbPath } = makeTempDbPath();
  const store = new SwarmHistoryStore({ dbPath, maxRetainedRuns: 2, maxTraceEvents: 2 });
  try {
    const startRes = store.saveRunStart({
      runId: 'r1',
      goal: 'Secret goal nbappr_v1.YWJjZGVm.deadbeef',
      createdAt: '2026-12-29T00:00:00Z',
    });
    assert.equal(startRes.ok, true);

    const finRes = store.finalizeRun({
      runId: 'r1',
      goal: 'Secret goal nbappr_v1.YWJjZGVm.deadbeef',
      status: 'COMPLETED',
      durationSeconds: 1.25,
      tasksCompleted: 1,
      totalTasks: 1,
      executionWaves: [['t1']],
      tasks: [
        {
          taskId: 't1',
          title: 'Sys info',
          assignedAgentId: 'agent-arch-01',
          assignedAgentName: 'Arch',
          toolName: 'system.get_info',
          dependencies: [],
          state: 'COMPLETED',
          verificationStatus: 'VERIFIED',
          sideEffecting: false,
        },
      ],
      trace: [
        { sequence: 1, eventId: 'e1', runId: 'r1', eventType: 'RUN_CREATED', status: 'PLANNING', timestamp: '2026-12-29T00:00:00Z', message: 'first' },
        { sequence: 2, eventId: 'e2', runId: 'r1', eventType: 'TASK_STARTED', status: 'RUNNING', timestamp: '2026-12-29T00:00:01Z', message: 'jwt eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.sig123456789', metadata: { sessionToken: 'secret-tok', approvalToken: 'appr-tok', okField: 'visible' } },
        { sequence: 3, eventId: 'e3', runId: 'r1', eventType: 'RUN_COMPLETED', status: 'COMPLETED', timestamp: '2026-12-29T00:00:02Z', message: 'done' },
      ],
      summary: 'Completed 1/1',
    });
    assert.equal(finRes.ok, true);

    const detail = store.getRun('r1');
    assert.ok(detail);
    assert.equal(detail.goal.includes('nbappr_v1.'), false);
    assert.ok(detail.goal.includes('[REDACTED_APPROVAL_TOKEN]'));
    // Trace capped to last 2 events
    assert.equal(detail.trace.length, 2);
    assert.equal(detail.trace[0].sequence, 2);
    assert.equal(detail.trace[0].message.includes('eyJhbGci'), false);
    assert.equal(detail.trace[0].metadata?.sessionToken, '[REDACTED]');
    assert.equal(detail.trace[0].metadata?.approvalToken, '[REDACTED]');
    assert.equal(detail.trace[0].metadata?.okField, 'visible');

    // Retention cap keeps only latest 2 runs
    store.saveRunStart({ runId: 'r2', goal: 'run 2', createdAt: '2026-12-29T00:01:00Z' });
    store.saveRunStart({ runId: 'r3', goal: 'run 3', createdAt: '2026-12-29T00:02:00Z' });
    const allRuns = store.listRuns({ status: 'ALL' });
    assert.equal(allRuns.length, 2);
    assert.equal(store.getRun('r1'), null);
    assert.equal(store.listRuns({ status: 'RUNNING' }).length, 2);
    assert.equal(store.listRuns({ status: 'COMPLETED' }).length, 0);
  } finally {
    store.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V1.3.5 restart restores history and marks interrupted runs safely without replaying completed or side-effecting tasks', () => {
  const { dir, dbPath } = makeTempDbPath();
  const s1 = new SwarmHistoryStore({ dbPath });
  s1.saveRunStart({ runId: 'r-int', goal: 'Interrupted multi-agent run' });
  s1.finalizeRun({
    runId: 'r-int',
    goal: 'Interrupted multi-agent run',
    status: 'RUNNING',
    tasksCompleted: 1,
    totalTasks: 4,
    tasks: [
      { taskId: 't-done', title: 'Done write', assignedAgentId: 'agent-ops-04', assignedAgentName: 'Ops', toolName: 'filesystem.write_file', dependencies: [], state: 'COMPLETED', sideEffecting: true },
      { taskId: 't-ro', title: 'Read info', assignedAgentId: 'agent-arch-01', assignedAgentName: 'Arch', toolName: 'system.get_info', dependencies: [], state: 'WAITING', sideEffecting: false },
      { taskId: 't-se', title: 'Uncertain write', assignedAgentId: 'agent-ops-04', assignedAgentName: 'Ops', toolName: 'filesystem.write_file', dependencies: [], state: 'RUNNING', sideEffecting: true },
      { taskId: 't-bad-cap', title: 'Bad capability', assignedAgentId: 'agent-ops-04', assignedAgentName: 'Ops', toolName: 'filesystem.read_file', dependencies: [], state: 'WAITING', sideEffecting: false },
    ],
  });
  s1.dispose();

  // Simulate restart with fresh store instance on same SQLite file
  const s2 = new SwarmHistoryStore({ dbPath });
  try {
    const marked = s2.markInterruptedRuns(TEST_ROSTER);
    assert.equal(marked, 1);

    const restored = s2.getRun('r-int');
    assert.ok(restored);
    assert.equal(restored.status, 'INTERRUPTED');
    assert.equal(restored.recoveryStatus, 'MANUAL_REVIEW_REQUIRED');

    const recovery = assessRunRecovery(restored, TEST_ROSTER);
    assert.equal(recovery.canAutoRecoverReadOnly, true);
    assert.equal(recovery.requiresManualReview, true);

    const byId = new Map(recovery.tasks.map((t) => [t.taskId, t]));
    assert.equal(byId.get('t-done')?.decision, 'SKIP_COMPLETED');
    assert.equal(byId.get('t-ro')?.decision, 'ELIGIBLE_READ_ONLY');
    assert.equal(byId.get('t-ro')?.requiresFreshApproval, false);
    assert.equal(byId.get('t-se')?.decision, 'MANUAL_REVIEW_REQUIRED');
    assert.equal(byId.get('t-se')?.requiresFreshApproval, true);
    assert.equal(byId.get('t-bad-cap')?.decision, 'BLOCKED');
    assert.equal(byId.get('t-bad-cap')?.reason, 'MISSING_AGENT_CAPABILITY');
  } finally {
    s2.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V1.3.5 handles corrupted records and unavailable DB gracefully', () => {
  // 1. Corrupted record fails closed for recovery
  const recovery = assessRunRecovery(
    {
      runId: 'r-corrupt',
      goal: 'corrupt',
      status: 'INTERRUPTED',
      createdAt: '2026-12-29T00:00:00Z',
      tasksCompleted: 0,
      totalTasks: 0,
      executionWaves: [],
      tasks: [],
      handoffs: [],
      trace: [],
      corrupted: true,
    },
    TEST_ROSTER
  );
  assert.equal(recovery.canAutoRecoverReadOnly, false);
  assert.equal(recovery.requiresManualReview, true);
  assert.equal(recovery.overallReason, 'CORRUPTED_OR_INCOMPLETE_RECORD');

  // 2. Disposed / unavailable store degrades cleanly without throwing
  const { dir, dbPath } = makeTempDbPath();
  const store = new SwarmHistoryStore({ dbPath });
  store.dispose();
  assert.equal(store.isAvailable(), false);
  assert.equal(store.saveRunStart({ runId: 'x', goal: 'g' }).ok, false);
  assert.deepEqual(store.listRuns(), []);
  assert.equal(store.getRun('x'), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('V1.3.5.1 SQLite recovery claim locks prevent duplicate/concurrent claims and corrupted task IDs fail closed', () => {
  const { dir, dbPath } = makeTempDbPath();
  const store = new SwarmHistoryStore({ dbPath });
  try {
    store.saveRunStart({ runId: 'r-claim', goal: 'Claim test' });

    // 1. SKIP_COMPLETED and BLOCKED are never claimable
    assert.equal(store.claimTaskForRecovery('r-claim', 't1', 'SKIP_COMPLETED', 'c1').ok, false);
    assert.equal(store.claimTaskForRecovery('r-claim', 't1', 'BLOCKED', 'c1').ok, false);

    // 2. First claim wins; simultaneous/duplicate second claim rejected atomically
    const first = store.claimTaskForRecovery('r-claim', 't-se', 'MANUAL_REVIEW_REQUIRED', 'claim-A');
    const second = store.claimTaskForRecovery('r-claim', 't-se', 'MANUAL_REVIEW_REQUIRED', 'claim-B');
    assert.equal(first.ok, true);
    assert.equal(second.ok, false);
    assert.ok(second.error?.includes('RECOVERY_ALREADY_CLAIMED'));

    // 3. Mismatched claimId cannot finalize another caller's claim
    assert.equal(store.finalizeTaskRecoveryClaim('r-claim', 't-se', 'claim-B', 'COMPLETED').ok, false);
    assert.equal(store.getTaskRecoveryClaim('r-claim', 't-se')?.status, 'CLAIMED');

    // 4. Matching claimId finalizes cleanly
    assert.equal(store.finalizeTaskRecoveryClaim('r-claim', 't-se', 'claim-A', 'COMPLETED').ok, true);
    assert.equal(store.getTaskRecoveryClaim('r-claim', 't-se')?.status, 'COMPLETED');

    // 5. Duplicate or dangerous taskId fails closed as CORRUPTED_OR_INCOMPLETE_RECORD
    const dupAssess = assessRunRecovery(
      {
        runId: 'r-dup',
        goal: 'dup',
        status: 'INTERRUPTED',
        createdAt: '2026-12-29T00:00:00Z',
        tasksCompleted: 0,
        totalTasks: 2,
        executionWaves: [],
        handoffs: [],
        trace: [],
        tasks: [
          { taskId: 't1', title: 'A', assignedAgentId: 'agent-arch-01', assignedAgentName: 'Arch', toolName: 'system.get_info', dependencies: [], state: 'WAITING', sideEffecting: false },
          { taskId: 't1', title: 'B', assignedAgentId: 'agent-arch-01', assignedAgentName: 'Arch', toolName: 'system.get_info', dependencies: [], state: 'WAITING', sideEffecting: false },
        ],
      },
      TEST_ROSTER
    );
    assert.equal(dupAssess.overallReason, 'CORRUPTED_OR_INCOMPLETE_RECORD');
    assert.equal(dupAssess.canAutoRecoverReadOnly, false);

    const protoAssess = assessRunRecovery(
      {
        runId: 'r-proto',
        goal: 'proto',
        status: 'INTERRUPTED',
        createdAt: '2026-12-29T00:00:00Z',
        tasksCompleted: 0,
        totalTasks: 1,
        executionWaves: [],
        handoffs: [],
        trace: [],
        tasks: [
          { taskId: '__proto__', title: 'Bad', assignedAgentId: 'agent-arch-01', assignedAgentName: 'Arch', toolName: 'system.get_info', dependencies: [], state: 'WAITING', sideEffecting: false },
        ],
      },
      TEST_ROSTER
    );
    assert.equal(protoAssess.overallReason, 'CORRUPTED_OR_INCOMPLETE_RECORD');
  } finally {
    store.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V1.3.5.1 SwarmOrchestrator enforces recoveryPolicy strictly at the execution boundary', async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { SwarmOrchestrator } = require('./swarmRuntime.cjs') as {
    SwarmOrchestrator: new (
      sessionTokenProvider?: () => string | undefined,
      approvalTokenProvider?: undefined,
      options?: Record<string, unknown>
    ) => {
      executeSwarmGoal: (goal: string) => Promise<{
        status: string;
        trace?: Array<{ eventType: string; taskId?: string; message: string }>;
      }>;
    };
  };

  const executedToolTaskIds: string[] = [];
  const makeStubPlanner = (tasks: Array<Record<string, unknown>>) => ({
    planGoal: async () => ({
      ok: true,
      planningMode: 'LLM' as const,
      tasks,
      dependencies: [],
    }),
  });
  const makeStubExecutor = () => ({
    executeTool: async (call: { callId: string; toolName: string }) => {
      executedToolTaskIds.push(call.callId);
      return {
        callId: call.callId,
        toolName: call.toolName,
        success: true,
        observationSummary: 'ok',
        verifiedState: true,
      };
    },
  });

  // 1. SKIP_COMPLETED skips ToolExecutor; BLOCKED never reaches ToolExecutor;
  //    MANUAL_REVIEW_REQUIRED halts without approvalHandler even for a LOW-risk tool;
  //    ELIGIBLE_READ_ONLY rejects a HIGH-risk tool; ELIGIBLE_READ_ONLY succeeds for LOW-risk tool
  const orch = new SwarmOrchestrator(undefined, undefined, {
    useLocalLlmPlanner: true,
    recoveryPolicy: {
      decisions: {
        't-skip': 'SKIP_COMPLETED',
        't-blocked': 'BLOCKED',
        't-manual': 'MANUAL_REVIEW_REQUIRED',
        't-fake-ro': 'ELIGIBLE_READ_ONLY',
        't-valid-ro': 'ELIGIBLE_READ_ONLY',
      },
      acquireClaim: (taskId: string) => taskId !== 't-claim-fail',
    },
    llmPlanner: makeStubPlanner([
      { taskId: 't-skip', title: 'Skip', description: 'Already done', assignedAgentId: 'agent-arch-01', assignedAgentName: 'Arch', state: 'WAITING', priority: 'NORMAL', toolName: 'system.get_info', toolArguments: {}, dependencies: [] },
      { taskId: 't-blocked', title: 'Blocked', description: 'Blocked', assignedAgentId: 'agent-arch-01', assignedAgentName: 'Arch', state: 'WAITING', priority: 'NORMAL', toolName: 'system.get_info', toolArguments: {}, dependencies: [] },
      { taskId: 't-manual', title: 'Manual', description: 'Needs fresh approval', assignedAgentId: 'agent-arch-01', assignedAgentName: 'Arch', state: 'WAITING', priority: 'NORMAL', toolName: 'system.get_info', toolArguments: {}, dependencies: [] },
      { taskId: 't-fake-ro', title: 'Fake RO', description: 'High-risk tool claiming RO', assignedAgentId: 'agent-ops-04', assignedAgentName: 'Ops', state: 'WAITING', priority: 'HIGH', toolName: 'filesystem.write_file', toolArguments: { path: 'data/x.txt', content: 'no' }, dependencies: [] },
      { taskId: 't-valid-ro', title: 'Valid RO', description: 'Allowed read-only', assignedAgentId: 'agent-arch-01', assignedAgentName: 'Arch', state: 'WAITING', priority: 'NORMAL', toolName: 'system.get_info', toolArguments: {}, dependencies: [] },
    ]),
  });
  (orch as any).toolExecutor = makeStubExecutor();

  const res = await orch.executeSwarmGoal('Enforce recovery boundary');
  assert.equal(res.status, 'FAILED');
  assert.deepEqual(executedToolTaskIds, ['call-t-valid-ro']);
  assert.ok((res.trace || []).some((e) => e.taskId === 't-skip' && e.eventType === 'TASK_COMPLETED' && e.message.includes('no replay')));
  assert.ok((res.trace || []).some((e) => e.taskId === 't-blocked' && e.message.includes('RECOVERY_BLOCKED')));
  assert.ok((res.trace || []).some((e) => e.taskId === 't-manual' && e.message.includes('fresh approval required')));
  assert.ok((res.trace || []).some((e) => e.taskId === 't-fake-ro' && e.message.includes('non-read-only tool')));

  // 2. Claim failure (DB error / duplicate concurrent claim) blocks execution before ToolExecutor
  const claimedExecuted: string[] = [];
  const claimFailOrch = new SwarmOrchestrator(undefined, undefined, {
    useLocalLlmPlanner: true,
    recoveryPolicy: {
      decisions: { 't-db-err': 'ELIGIBLE_READ_ONLY' },
      acquireClaim: () => {
        throw new Error('SQLITE_BUSY');
      },
    },
    llmPlanner: makeStubPlanner([
      { taskId: 't-db-err', title: 'DB fail', description: 'DB error', assignedAgentId: 'agent-arch-01', assignedAgentName: 'Arch', state: 'WAITING', priority: 'NORMAL', toolName: 'system.get_info', toolArguments: {}, dependencies: [] },
    ]),
  });
  (claimFailOrch as any).toolExecutor = {
    executeTool: async (call: { callId: string; toolName: string }) => {
      claimedExecuted.push(call.callId);
      return { callId: call.callId, toolName: call.toolName, success: true, verifiedState: true };
    },
  };
  const dbFailRes = await claimFailOrch.executeSwarmGoal('Claim error test');
  assert.equal(dbFailRes.status, 'FAILED');
  assert.equal(claimedExecuted.length, 0);
  assert.ok((dbFailRes.trace || []).some((e) => e.taskId === 't-db-err' && e.message.includes('exclusive recovery claim')));
});

test('V1.3.6 claim inspection, stale detection, manual reconciliation, optimistic locking, and secret redaction', () => {
  const { dir, dbPath } = makeTempDbPath();
  const store = new SwarmHistoryStore({ dbPath });
  try {
    store.saveRunStart({ runId: 'r-rec', goal: 'Reconcile test' });
    store.finalizeRun({
      runId: 'r-rec',
      goal: 'Reconcile test',
      status: 'INTERRUPTED',
      tasksCompleted: 0,
      totalTasks: 3,
      tasks: [
        { taskId: 't-comp', title: 'Write A', assignedAgentId: 'agent-ops-04', assignedAgentName: 'Ops', toolName: 'filesystem.write_file', dependencies: [], state: 'RUNNING', sideEffecting: true },
        { taskId: 't-notrun', title: 'Write B', assignedAgentId: 'agent-ops-04', assignedAgentName: 'Ops', toolName: 'filesystem.write_file', dependencies: [], state: 'RUNNING', sideEffecting: true },
        { taskId: 't-unk', title: 'Write C', assignedAgentId: 'agent-ops-04', assignedAgentName: 'Ops', toolName: 'filesystem.write_file', dependencies: [], state: 'RUNNING', sideEffecting: true },
      ],
    });

    assert.equal(store.claimTaskForRecovery('r-rec', 't-comp', 'MANUAL_REVIEW_REQUIRED', 'cid-comp').ok, true);
    assert.equal(store.claimTaskForRecovery('r-rec', 't-notrun', 'MANUAL_REVIEW_REQUIRED', 'cid-notrun').ok, true);
    assert.equal(store.claimTaskForRecovery('r-rec', 't-unk', 'MANUAL_REVIEW_REQUIRED', 'cid-unk').ok, true);

    // 1. Read-only inspection + stale claim detection (never auto-releases)
    const futureMs = Date.now() + 10 * 60 * 1000;
    const inspected = store.listRecoveryClaims({ unresolvedOnly: true, staleThresholdMs: 5 * 60 * 1000, nowMs: futureMs });
    assert.equal(inspected.length, 3);
    assert.ok(inspected.every((c) => c.isStale && c.unresolved && !c.outcomeKnown));

    const compClaim = inspected.find((c) => c.taskId === 't-comp')!;
    const notRunClaim = inspected.find((c) => c.taskId === 't-notrun')!;
    const unkClaim = inspected.find((c) => c.taskId === 't-unk')!;

    // 2. Reject missing confirmation, missing reason, missing evidence, wrong claimId, stale state
    assert.equal(
      store.reconcileRecoveryClaim({
        runId: 'r-rec', taskId: 't-comp', claimId: 'cid-comp',
        expectedStatus: compClaim.status, expectedUpdatedAt: compClaim.updatedAt,
        outcome: 'CONFIRMED_COMPLETED', reason: 'verified', evidenceRef: 'sha256:abc', confirmed: false,
      }).error,
      'EXPLICIT_CONFIRMATION_REQUIRED'
    );
    assert.equal(
      store.reconcileRecoveryClaim({
        runId: 'r-rec', taskId: 't-comp', claimId: 'cid-comp',
        expectedStatus: compClaim.status, expectedUpdatedAt: compClaim.updatedAt,
        outcome: 'CONFIRMED_COMPLETED', reason: '   ', evidenceRef: 'sha256:abc', confirmed: true,
      }).error,
      'REASON_REQUIRED'
    );
    assert.equal(
      store.reconcileRecoveryClaim({
        runId: 'r-rec', taskId: 't-comp', claimId: 'cid-comp',
        expectedStatus: compClaim.status, expectedUpdatedAt: compClaim.updatedAt,
        outcome: 'CONFIRMED_COMPLETED', reason: 'verified', evidenceRef: '  ', confirmed: true,
      }).error,
      'EVIDENCE_REF_REQUIRED'
    );
    assert.equal(
      store.reconcileRecoveryClaim({
        runId: 'r-rec', taskId: 't-comp', claimId: 'wrong-cid',
        expectedStatus: compClaim.status, expectedUpdatedAt: compClaim.updatedAt,
        outcome: 'CONFIRMED_COMPLETED', reason: 'verified', evidenceRef: 'sha256:abc', confirmed: true,
      }).error,
      'CLAIM_ID_MISMATCH'
    );
    assert.equal(
      store.reconcileRecoveryClaim({
        runId: 'r-rec', taskId: 't-comp', claimId: 'cid-comp',
        expectedStatus: compClaim.status, expectedUpdatedAt: '1999-01-01T00:00:00Z',
        outcome: 'CONFIRMED_COMPLETED', reason: 'verified', evidenceRef: 'sha256:abc', confirmed: true,
      }).error,
      'STALE_CLAIM_STATE'
    );

    // 3. CONFIRMED_COMPLETED reconciles cleanly, redacts secrets, updates task state, blocks double reconciliation
    const compOk = store.reconcileRecoveryClaim({
      runId: 'r-rec', taskId: 't-comp', claimId: 'cid-comp',
      expectedStatus: compClaim.status, expectedUpdatedAt: compClaim.updatedAt,
      outcome: 'CONFIRMED_COMPLETED',
      reason: 'Output verified with token nbappr_v1.YWJjZGVm.deadbeef',
      evidenceRef: 'file-hash:eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.sig123456789',
      confirmed: true,
    });
    assert.equal(compOk.ok, true);
    assert.equal(compOk.newStatus, 'CONFIRMED_COMPLETED');
    // Stale/concurrent second reconciliation rejected
    assert.ok(
      store.reconcileRecoveryClaim({
        runId: 'r-rec', taskId: 't-comp', claimId: 'cid-comp',
        expectedStatus: compClaim.status, expectedUpdatedAt: compClaim.updatedAt,
        outcome: 'CONFIRMED_NOT_EXECUTED', reason: 'retry', evidenceRef: 'ref', confirmed: true,
      }).error?.includes('CLAIM_ALREADY_RECONCILED')
    );

    const updatedRun = store.getRun('r-rec');
    assert.equal(updatedRun?.tasksCompleted, 1);
    assert.equal(updatedRun?.tasks.find((t) => t.taskId === 't-comp')?.state, 'COMPLETED');

    // 4. CONFIRMED_NOT_EXECUTED preserves claim record & audit history (never silently deletes)
    const notRunOk = store.reconcileRecoveryClaim({
      runId: 'r-rec', taskId: 't-notrun', claimId: 'cid-notrun',
      expectedStatus: notRunClaim.status, expectedUpdatedAt: notRunClaim.updatedAt,
      outcome: 'CONFIRMED_NOT_EXECUTED', reason: 'Process crashed before syscall', evidenceRef: 'audit:evt-42', confirmed: true,
    });
    assert.equal(notRunOk.ok, true);
    assert.equal(store.getTaskRecoveryClaim('r-rec', 't-notrun')?.status, 'CONFIRMED_NOT_EXECUTED');

    // 5. OUTCOME_UNKNOWN preserves unresolved claim lock
    const unkOk = store.reconcileRecoveryClaim({
      runId: 'r-rec', taskId: 't-unk', claimId: 'cid-unk',
      expectedStatus: unkClaim.status, expectedUpdatedAt: unkClaim.updatedAt,
      outcome: 'OUTCOME_UNKNOWN', reason: 'Logs inconclusive', evidenceRef: 'ticket:101', confirmed: true,
    });
    assert.equal(unkOk.ok, true);

    const after = store.listRecoveryClaims({ unresolvedOnly: false });
    const compAfter = after.find((c) => c.taskId === 't-comp')!;
    const unkAfter = after.find((c) => c.taskId === 't-unk')!;
    assert.equal(compAfter.outcomeKnown, true);
    assert.equal(compAfter.unresolved, false);
    assert.equal(compAfter.reconciliationHistory.length, 1);
    assert.equal(compAfter.reconciliationHistory[0].reason.includes('nbappr_v1.'), false);
    assert.equal(compAfter.reconciliationHistory[0].evidenceRef.includes('eyJhbGci'), false);
    assert.equal(unkAfter.unresolved, true);
    assert.equal(unkAfter.outcomeKnown, false);
    assert.equal(store.checkIntegrity().ok, true);
  } finally {
    store.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V1.3.7 end-to-end recovery lifecycle integrates claim reconciliation into fresh assessment and execution', async () => {
  const { dir, dbPath } = makeTempDbPath();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { SwarmOrchestrator } = require('./swarmRuntime.cjs') as {
    SwarmOrchestrator: new (
      sessionTokenProvider?: () => string | undefined,
      approvalTokenProvider?: undefined,
      options?: Record<string, unknown>
    ) => {
      executeSwarmGoal: (goal: string) => Promise<{
        status: string;
        tasksCompleted: number;
        totalTasks: number;
        trace?: Array<{ sequence: number; eventType: string; taskId?: string; message: string }>;
      }>;
    };
  };

  // Phase 1: Interrupted run with 4 tasks
  const s1 = new SwarmHistoryStore({ dbPath });
  s1.saveRunStart({ runId: 'r-e2e', goal: 'E2E recovery test' });
  s1.finalizeRun({
    runId: 'r-e2e',
    goal: 'E2E recovery test',
    status: 'RUNNING',
    tasksCompleted: 0,
    totalTasks: 4,
    tasks: [
      { taskId: 't-ro', title: 'Read info', assignedAgentId: 'agent-arch-01', assignedAgentName: 'Arch', toolName: 'system.get_info', dependencies: [], state: 'RUNNING', sideEffecting: false },
      { taskId: 't-comp', title: 'Confirmed done', assignedAgentId: 'agent-ops-04', assignedAgentName: 'Ops', toolName: 'filesystem.write_file', dependencies: [], state: 'RUNNING', sideEffecting: true },
      { taskId: 't-unk', title: 'Unknown side effect', assignedAgentId: 'agent-ops-04', assignedAgentName: 'Ops', toolName: 'filesystem.write_file', dependencies: [], state: 'RUNNING', sideEffecting: true },
      { taskId: 't-tamper', title: 'Tampered tool', assignedAgentId: 'agent-arch-01', assignedAgentName: 'Arch', toolName: 'system.get_info', dependencies: [], state: 'WAITING', sideEffecting: false },
    ],
  });
  // Existing claims from before crash
  assert.equal(s1.claimTaskForRecovery('r-e2e', 't-ro', 'ELIGIBLE_READ_ONLY', 'cid-ro').ok, true);
  assert.equal(s1.claimTaskForRecovery('r-e2e', 't-comp', 'MANUAL_REVIEW_REQUIRED', 'cid-comp').ok, true);
  assert.equal(s1.claimTaskForRecovery('r-e2e', 't-unk', 'MANUAL_REVIEW_REQUIRED', 'cid-unk').ok, true);
  s1.dispose();

  // Phase 2: Restart -> detect interrupted run -> inspect & manually reconcile
  const s2 = new SwarmHistoryStore({ dbPath });
  try {
    assert.equal(s2.markInterruptedRuns(TEST_ROSTER), 1);
    const claims = s2.listRecoveryClaims({ unresolvedOnly: true });
    assert.equal(claims.length, 3);

    const cRo = claims.find((c) => c.taskId === 't-ro')!;
    const cComp = claims.find((c) => c.taskId === 't-comp')!;
    const cUnk = claims.find((c) => c.taskId === 't-unk')!;

    assert.equal(s2.reconcileRecoveryClaim({
      runId: 'r-e2e', taskId: 't-ro', claimId: cRo.claimId,
      expectedStatus: cRo.status, expectedUpdatedAt: cRo.updatedAt,
      outcome: 'CONFIRMED_NOT_EXECUTED', reason: 'Verified never ran', evidenceRef: 'ev:ro', confirmed: true,
    }).ok, true);
    assert.equal(s2.reconcileRecoveryClaim({
      runId: 'r-e2e', taskId: 't-comp', claimId: cComp.claimId,
      expectedStatus: cComp.status, expectedUpdatedAt: cComp.updatedAt,
      outcome: 'CONFIRMED_COMPLETED', reason: 'Verified already wrote file', evidenceRef: 'ev:comp', confirmed: true,
    }).ok, true);
    assert.equal(s2.reconcileRecoveryClaim({
      runId: 'r-e2e', taskId: 't-unk', claimId: cUnk.claimId,
      expectedStatus: cUnk.status, expectedUpdatedAt: cUnk.updatedAt,
      outcome: 'OUTCOME_UNKNOWN', reason: 'Inconclusive logs', evidenceRef: 'ev:unk', confirmed: true,
    }).ok, true);

    // Phase 3: Fresh recovery assessment incorporates reconciled claims + detects tampering
    const assessment = s2.assessRunRecoveryWithClaims('r-e2e', TEST_ROSTER, {
      expectedToolByTaskId: { 't-tamper': 'filesystem.read_file' }, // Mismatch!
    });
    assert.ok(assessment);
    const byId = new Map(assessment.tasks.map((t) => [t.taskId, t]));
    assert.equal(byId.get('t-ro')?.decision, 'ELIGIBLE_READ_ONLY');
    assert.equal(byId.get('t-comp')?.decision, 'SKIP_COMPLETED');
    assert.equal(byId.get('t-unk')?.decision, 'MANUAL_REVIEW_REQUIRED');
    assert.equal(byId.get('t-unk')?.reason, 'UNRESOLVED_CLAIM:OUTCOME_UNKNOWN');
    assert.equal(byId.get('t-tamper')?.decision, 'BLOCKED');
    assert.equal(byId.get('t-tamper')?.reason, 'PERSISTED_TASK_TAMPERING_DETECTED');

    // Phase 4: Execute ONLY allowed task through orchestrator boundary
    const executed: string[] = [];
    const decisions: Record<string, string> = {};
    for (const t of assessment.tasks) decisions[t.taskId] = t.decision;
    const orch = new SwarmOrchestrator(undefined, undefined, {
      useLocalLlmPlanner: true,
      recoveryPolicy: { decisions },
      llmPlanner: {
        planGoal: async () => ({
          ok: true,
          planningMode: 'LLM' as const,
          tasks: [
            { taskId: 't-ro', title: 'Read info', description: 'RO', assignedAgentId: 'agent-arch-01', assignedAgentName: 'Arch', state: 'WAITING', priority: 'NORMAL', toolName: 'system.get_info', toolArguments: {}, dependencies: [] },
            { taskId: 't-comp', title: 'Confirmed done', description: 'Skip', assignedAgentId: 'agent-ops-04', assignedAgentName: 'Ops', state: 'WAITING', priority: 'HIGH', toolName: 'filesystem.write_file', toolArguments: { path: 'data/a.txt', content: '1' }, dependencies: [] },
            { taskId: 't-unk', title: 'Unknown', description: 'Review', assignedAgentId: 'agent-ops-04', assignedAgentName: 'Ops', state: 'WAITING', priority: 'HIGH', toolName: 'filesystem.write_file', toolArguments: { path: 'data/b.txt', content: '2' }, dependencies: [] },
            { taskId: 't-tamper', title: 'Tampered', description: 'Blocked', assignedAgentId: 'agent-arch-01', assignedAgentName: 'Arch', state: 'WAITING', priority: 'NORMAL', toolName: 'system.get_info', toolArguments: {}, dependencies: [] },
          ],
          dependencies: [],
        }),
      },
    });
    (orch as any).toolExecutor = {
      executeTool: async (call: { callId: string; toolName: string }) => {
        executed.push(call.callId);
        return { callId: call.callId, toolName: call.toolName, success: true, observationSummary: 'ok', verifiedState: true };
      },
    };
    const res = await orch.executeSwarmGoal('E2E recovery test');
    assert.deepEqual(executed, ['call-t-ro']);
    assert.equal(res.status, 'FAILED'); // t-unk and t-tamper intentionally blocked
    assert.equal(s2.checkIntegrity().ok, true);
  } finally {
    s2.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
