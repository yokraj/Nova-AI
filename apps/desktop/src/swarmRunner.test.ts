import test from 'node:test';
import assert from 'node:assert/strict';
import { computeCanonicalArgsHash, SwarmApprovalBroker } from './swarmRunner';

test('SwarmApprovalBroker approves valid matching request once and rejects replay', async () => {
  const broker = new SwarmApprovalBroker();
  const started = broker.startRun('test goal');
  assert.equal(started.ok, true);
  assert.ok(started.runId);

  const args = { path: 'data/swarm_workspace/README.txt' };
  const hash = computeCanonicalArgsHash('filesystem.read_file', args);
  const approvalPromise = broker.requestApproval({
    runId: started.runId,
    taskId: 't1',
    title: 'Read README',
    toolName: 'filesystem.read_file',
    toolArguments: args,
    reason: 'Needs approval',
    agentId: 'a1',
    agentName: 'QA Agent',
  });

  // State survives renderer reload
  const state = broker.getState();
  assert.equal(state.runId, started.runId);
  assert.equal(state.pendingApprovals.length, 1);

  // Mismatched hash rejected
  const mismatch = broker.submitDecision({
    runId: started.runId,
    taskId: 't1',
    argsHash: 'deadbeef',
    approved: true,
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.error, 'APPROVAL_ARGS_MISMATCH');

  // Matching approval succeeds once
  const ok = broker.submitDecision({
    runId: started.runId,
    taskId: 't1',
    argsHash: hash,
    approved: true,
  });
  assert.equal(ok.ok, true);
  assert.equal(await approvalPromise, true);

  // Replay rejected
  const replay = broker.submitDecision({
    runId: started.runId,
    taskId: 't1',
    argsHash: hash,
    approved: true,
  });
  assert.equal(replay.ok, false);
  broker.finishRun('COMPLETED');
});

test('SwarmApprovalBroker fails closed on reject, cancel, and timeout', async () => {
  const broker = new SwarmApprovalBroker();
  const started = broker.startRun('reject goal');
  assert.ok(started.runId);

  const args = { path: 'x' };
  const hash = computeCanonicalArgsHash('filesystem.write_file', args);

  const pReject = broker.requestApproval({
    runId: started.runId,
    taskId: 't-rej',
    title: 'Write',
    toolName: 'filesystem.write_file',
    toolArguments: args,
    reason: 'Needs approval',
    agentId: 'a1',
    agentName: 'Ops',
  });
  broker.submitDecision({ runId: started.runId, taskId: 't-rej', argsHash: hash, approved: false });
  assert.equal(await pReject, false);

  const pTimeout = broker.requestApproval(
    {
      runId: started.runId,
      taskId: 't-to',
      title: 'Timeout',
      toolName: 'filesystem.write_file',
      toolArguments: args,
      reason: 'Needs approval',
      agentId: 'a1',
      agentName: 'Ops',
    },
    30
  );
  assert.equal(await pTimeout, false);

  const pCancel = broker.requestApproval({
    runId: started.runId,
    taskId: 't-can',
    title: 'Cancel',
    toolName: 'filesystem.write_file',
    toolArguments: args,
    reason: 'Needs approval',
    agentId: 'a1',
    agentName: 'Ops',
  });
  broker.cancelRun(started.runId);
  assert.equal(await pCancel, false);
});

test('getSwarmToolRiskLevel classifies all six tools and fails closed for unknown tools', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { getSwarmToolRiskLevel } = require('./swarmRuntime.cjs') as {
    getSwarmToolRiskLevel: (toolName: string) => 'LOW' | 'HIGH';
  };
  assert.equal(getSwarmToolRiskLevel('system.get_info'), 'LOW');
  assert.equal(getSwarmToolRiskLevel('system.process_list'), 'LOW');
  assert.equal(getSwarmToolRiskLevel('filesystem.read_file'), 'LOW');
  assert.equal(getSwarmToolRiskLevel('filesystem.create_directory'), 'HIGH');
  assert.equal(getSwarmToolRiskLevel('filesystem.create_file'), 'HIGH');
  assert.equal(getSwarmToolRiskLevel('filesystem.write_file'), 'HIGH');
  // Unknown / prototype-key tools must fail closed as HIGH
  assert.equal(getSwarmToolRiskLevel('shell.execute'), 'HIGH');
  assert.equal(getSwarmToolRiskLevel('toString'), 'HIGH');
  assert.equal(getSwarmToolRiskLevel(''), 'HIGH');
});
