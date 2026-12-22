import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NativeBridgeServer, computeNativeBridgeArgsHash } from '../server/nativeBridgeServer';
import { NativeBridgeClient } from '../client/nativeBridgeClient';
import { NativeBridgeRequest } from '../types/nativeBridgeRequest';

function mintApprovalToken(params: {
  secret: string;
  jti?: string;
  userId: string;
  capability: NativeBridgeRequest['capability'];
  action: NativeBridgeRequest['action'];
  target?: Record<string, any>;
  parameters?: Record<string, any>;
  expiresAtMs?: number;
}): string {
  const payload = {
    jti: params.jti || `nbjti_${crypto.randomBytes(12).toString('hex')}`,
    sub: params.userId,
    cap: params.capability,
    act: params.action,
    argsHash: computeNativeBridgeArgsHash(
      params.capability,
      params.action,
      params.target || {},
      params.parameters || {}
    ),
    exp: params.expiresAtMs ?? Date.now() + 60_000,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', params.secret).update(payloadB64).digest('hex');
  return `nbappr_v1.${payloadB64}.${sig}`;
}

export async function runNativeBridgeApprovalTokenTests(): Promise<void> {
  const testPort = 3981;
  const sessionMasterSecret = 'unit-test-bridge-session-secret-0123456789abcdef';
  const approvalSecret = 'unit-test-approval-signing-secret-fedcba9876543210';
  const tmpRelFile = `data/tmp_bridge_test_${Date.now()}.txt`;
  const tmpAbsFile = path.resolve('C:\\Projects\\Nova-AI', tmpRelFile);

  const server = new NativeBridgeServer({
    sessionSecret: sessionMasterSecret,
    approvalSecret,
    backendUrl: 'http://127.0.0.1:19999', // intentionally offline backend to verify fail-closed default
  });

  const started = await server.start(testPort);
  assert.equal(started, true, 'NativeBridgeServer must bind on ephemeral test port');

  const sessionToken = server.getSessionSecret();
  const client = new NativeBridgeClient(`http://127.0.0.1:${testPort}`);

  try {
    // Test 1: Valid single-use ServerApprovalManager token succeeds on an OS/filesystem action
    const validTarget = { rawTarget: tmpRelFile };
    const validParams = { contentPayload: 'approved-bridge-content' };
    const validToken = mintApprovalToken({
      secret: approvalSecret,
      userId: 'user-alice',
      capability: 'FILE_SYSTEM',
      action: 'WRITE_TEXT_FILE',
      target: validTarget,
      parameters: validParams,
    });

    const resValid = await client.executeNative({
      requestId: 'req-valid-1',
      capability: 'FILE_SYSTEM',
      action: 'WRITE_TEXT_FILE',
      target: validTarget,
      parameters: validParams,
      authorization: {
        userId: 'user-alice',
        sessionToken,
        riskLevel: 'MEDIUM',
        approvalToken: validToken,
      },
      timestamp: new Date().toISOString(),
    });
    assert.equal(resValid.status, 'COMPLETED', `Valid token should succeed, got: ${JSON.stringify(resValid)}`);
    assert.equal(fs.existsSync(tmpAbsFile), true, 'Approved file write should execute');

    // Test 2: Consumed token replay is rejected even with valid session token
    const resReplay = await client.executeNative({
      requestId: 'req-replay-2',
      capability: 'FILE_SYSTEM',
      action: 'WRITE_TEXT_FILE',
      target: validTarget,
      parameters: { ...validParams },
      authorization: {
        userId: 'user-alice',
        sessionToken,
        riskLevel: 'MEDIUM',
        approvalToken: validToken,
      },
      timestamp: new Date().toISOString(),
    });
    assert.equal(resReplay.status, 'DENIED', 'Replayed token must be DENIED');
    assert.equal(resReplay.errorReason, 'APPROVAL_REPLAYED');

    // Test 3: Argument-hash mismatch rejected (tampered content/target must fail closed)
    const hashBoundToken = mintApprovalToken({
      secret: approvalSecret,
      userId: 'user-alice',
      capability: 'FILE_SYSTEM',
      action: 'WRITE_TEXT_FILE',
      target: validTarget,
      parameters: { contentPayload: 'benign-content' },
    });
    const resTampered = await client.executeNative({
      requestId: 'req-tampered-3',
      capability: 'FILE_SYSTEM',
      action: 'WRITE_TEXT_FILE',
      target: validTarget,
      parameters: { contentPayload: 'malicious-tampered-content' },
      authorization: {
        userId: 'user-alice',
        sessionToken,
        riskLevel: 'MEDIUM',
        approvalToken: hashBoundToken,
      },
      timestamp: new Date().toISOString(),
    });
    assert.equal(resTampered.status, 'DENIED', 'Altered arguments must be DENIED');
    assert.equal(resTampered.errorReason, 'APPROVAL_ARGS_MISMATCH');

    // Owner mismatch rejected as well
    const ownerBoundToken = mintApprovalToken({
      secret: approvalSecret,
      userId: 'user-alice',
      capability: 'SYSTEM_CONTROL',
      action: 'GET_ACTIVE_WINDOW',
    });
    const resWrongOwner = await client.executeNative({
      requestId: 'req-wrong-owner-3b',
      capability: 'SYSTEM_CONTROL',
      action: 'GET_ACTIVE_WINDOW',
      target: { rawTarget: 'desktop' },
      authorization: {
        userId: 'user-mallory',
        sessionToken,
        riskLevel: 'LOW',
        approvalToken: ownerBoundToken,
      },
      timestamp: new Date().toISOString(),
    });
    assert.equal(resWrongOwner.status, 'DENIED', 'Owner mismatch must be DENIED');
    assert.equal(resWrongOwner.errorReason, 'APPROVAL_OWNER_MISMATCH');

    // Test 4: Missing token rejected on OS action (even with valid sessionToken!)
    const deleteFile = path.resolve('C:\\Projects\\Nova-AI', tmpRelFile);
    const resNoToken = await client.executeNative({
      requestId: 'req-missing-4',
      capability: 'FILE_SYSTEM',
      action: 'DELETE_FILE',
      target: { rawTarget: tmpRelFile },
      authorization: {
        userId: 'user-alice',
        sessionToken,
        riskLevel: 'HIGH',
      },
      timestamp: new Date().toISOString(),
    });
    assert.equal(resNoToken.status, 'DENIED', 'Missing approvalToken must be DENIED');
    assert.equal(resNoToken.errorReason, 'MISSING_APPROVAL_TOKEN');
    assert.equal(fs.existsSync(deleteFile), true, 'Unapproved DELETE_FILE must NOT execute on disk');

    // Test 5: Expired token rejected
    const expiredToken = mintApprovalToken({
      secret: approvalSecret,
      userId: 'user-alice',
      capability: 'SYSTEM_CONTROL',
      action: 'GET_ACTIVE_WINDOW',
      target: { rawTarget: 'desktop' },
      expiresAtMs: Date.now() - 5000,
    });
    const resExpired = await client.executeNative({
      requestId: 'req-expired-5',
      capability: 'SYSTEM_CONTROL',
      action: 'GET_ACTIVE_WINDOW',
      target: { rawTarget: 'desktop' },
      authorization: {
        userId: 'user-alice',
        sessionToken,
        riskLevel: 'LOW',
        approvalToken: expiredToken,
      },
      timestamp: new Date().toISOString(),
    });
    assert.equal(resExpired.status, 'DENIED', 'Expired approvalToken must be DENIED');
    assert.equal(resExpired.errorReason, 'APPROVAL_EXPIRED');

    // Test 6 (bonus fail-closed check): Opaque ServerApprovalManager token (`appr_*`) fails closed when backend is unreachable
    const resOpaqueOffline = await client.executeNative({
      requestId: 'req-opaque-6',
      capability: 'SYSTEM_CONTROL',
      action: 'GET_ACTIVE_WINDOW',
      target: { rawTarget: 'desktop' },
      authorization: {
        userId: 'user-alice',
        sessionToken,
        riskLevel: 'LOW',
        approvalToken: 'appr_deadbeef000000000000000000000000',
      },
      timestamp: new Date().toISOString(),
    });
    assert.equal(resOpaqueOffline.status, 'DENIED', 'Unreachable backend verifier must fail closed');
    assert.equal(resOpaqueOffline.errorReason, 'APPROVAL_BACKEND_UNREACHABLE');

    console.log('ALL_NATIVE_BRIDGE_APPROVAL_TOKEN_TESTS_PASSED (5/5 core + owner + fail-closed)');
  } finally {
    if (fs.existsSync(tmpAbsFile)) {
      fs.unlinkSync(tmpAbsFile);
    }
    await server.stop();
  }
}

runNativeBridgeApprovalTokenTests().catch((err) => {
  console.error('NATIVE_BRIDGE_APPROVAL_TEST_FAILED:', err);
  process.exit(1);
});
