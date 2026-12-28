import { CapabilityAdapter } from '../../execution-runtime/types/capability';
import { ExecutionRequest } from '../../execution-runtime/types/executionRequest';
import { ExecutionResult } from '../../execution-runtime/types/executionResult';
import { PathSecurity } from '../security/pathSecurity';
import { PathResolver } from '../resolvers/pathResolver';
import { FileSystemPolicy } from '../security/filesystemPolicy';
import { FileSystemOperationType } from '../types/fileSystemOperation';
import { NativeBridgeClient } from '../../native-bridge/client/nativeBridgeClient';
import { NativeBridgeRequest } from '../../native-bridge/types/nativeBridgeRequest';
import { NativeFileSystemAction } from '../../native-bridge/types/nativeBridgeCapability';

export class WindowsFileSystemAdapter implements CapabilityAdapter {
  capabilityName = 'FILE_SYSTEM';
  private pathSecurity = new PathSecurity();
  private pathResolver = new PathResolver();
  private policy = new FileSystemPolicy();
  private bridgeClient = new NativeBridgeClient();

  canHandle(request: ExecutionRequest): boolean {
    return (
      request.capability === 'FILE_SYSTEM' ||
      request.capability === 'FILE_SYSTEM_CONTROL'
    );
  }

  async validate(request: ExecutionRequest): Promise<boolean> {
    const primaryPath = this.pathResolver.resolve(request.target);
    const secPath = request.parameters?.destination ? this.pathResolver.resolve(request.parameters.destination) : null;

    const pSec = this.pathSecurity.isSafePath(primaryPath);
    if (!pSec.safe) return false;

    if (secPath) {
      const sSec = this.pathSecurity.isSafePath(secPath);
      if (!sSec.safe) return false;
    }

    return true;
  }

  async execute(request: ExecutionRequest): Promise<ExecutionResult> {
    const startedAt = new Date().toISOString();
    const op = (request.action as FileSystemOperationType) || 'READ_DIRECTORY';
    const primaryPath = this.pathResolver.resolve(request.target);
    const secPath = request.parameters?.destination ? this.pathResolver.resolve(request.parameters.destination) : undefined;

    // Path security check
    const secCheck = this.pathSecurity.isSafePath(primaryPath);
    if (!secCheck.safe) {
      return {
        executionId: request.executionId,
        status: 'DENIED',
        capability: request.capability,
        action: request.action,
        target: primaryPath,
        startedAt,
        completedAt: new Date().toISOString(),
        durationSeconds: 0.1,
        verification: 'VERIFICATION_FAILED',
        message: secCheck.reason || 'Path security check failed.',
        error: 'PATH_TRAVERSAL_DETECTED',
      };
    }

    const bridgeSessionToken =
      (typeof request.sessionToken === 'string' && request.sessionToken.trim()) ||
      (typeof request.parameters?.bridgeSessionToken === 'string' && request.parameters.bridgeSessionToken.trim()) ||
      (typeof request.parameters?.sessionToken === 'string' && request.parameters.sessionToken.trim()) ||
      '';

    if (!bridgeSessionToken) {
      return {
        executionId: request.executionId,
        status: 'DENIED',
        capability: request.capability,
        action: request.action,
        target: primaryPath,
        startedAt,
        completedAt: new Date().toISOString(),
        durationSeconds: 0,
        verification: 'VERIFICATION_FAILED',
        message: 'Native Bridge session token required: unauthenticated frontend filesystem requests are denied.',
        error: 'MISSING_BRIDGE_SESSION',
      };
    }

    // Try executing natively via Native Bridge
    const bridgeReq: NativeBridgeRequest = {
      requestId: request.executionId,
      capability: 'FILE_SYSTEM',
      action: op as NativeFileSystemAction,
      target: {
        rawTarget: request.target,
        resolvedPath: primaryPath,
      },
      parameters: {
        destinationPath: secPath,
        contentPayload: request.parameters?.content,
        pattern: request.parameters?.pattern,
        extension: request.parameters?.extension,
      },
      authorization: {
        userId: request.requestedBy || 'user',
        sessionToken: bridgeSessionToken,
        ...(request.approvalToken?.trim() ? { approvalToken: request.approvalToken.trim() } : {}),
        riskLevel: request.riskLevel || 'LOW',
      },
      timestamp: startedAt,
    };

    const bridgeRes = await this.bridgeClient.executeNative(bridgeReq, { signal: request.signal });

    if (bridgeRes.status === 'COMPLETED') {
      return {
        executionId: request.executionId,
        status: 'COMPLETED',
        capability: request.capability,
        action: request.action,
        target: primaryPath,
        startedAt,
        completedAt: new Date().toISOString(),
        durationSeconds: bridgeRes.durationSeconds,
        verification: bridgeRes.verification as any,
        message: bridgeRes.message,
        metadata: {
          itemsFound: bridgeRes.resultData?.items,
          contentOutput: bridgeRes.resultData?.contentOutput,
          sizeBytes: bridgeRes.resultData?.sizeBytes,
          nativeBridge: true,
        },
      };
    }

    // Fail closed when Native Bridge does not complete the real OS filesystem action (no silent virtualStorage fallback)
    return {
      executionId: request.executionId,
      status: bridgeRes.status === 'DENIED' ? 'DENIED' : 'FAILED',
      capability: request.capability,
      action: request.action,
      target: primaryPath,
      startedAt,
      completedAt: new Date().toISOString(),
      durationSeconds: bridgeRes.durationSeconds || 0.01,
      verification: 'VERIFICATION_FAILED',
      message:
        bridgeRes.message ||
        'Native Bridge unavailable or rejected filesystem request; virtual storage fallback is disabled.',
      error: bridgeRes.errorReason || 'NATIVE_BRIDGE_UNAVAILABLE',
    };
  }

  async verify(request: ExecutionRequest): Promise<boolean> {
    const primaryPath = this.pathResolver.resolve(request.target);
    const secCheck = this.pathSecurity.isSafePath(primaryPath);
    if (!secCheck.safe) return false;
    const bridgeSessionToken =
      (typeof request.sessionToken === 'string' && request.sessionToken.trim()) ||
      (typeof request.parameters?.bridgeSessionToken === 'string' && request.parameters.bridgeSessionToken.trim()) ||
      (typeof request.parameters?.sessionToken === 'string' && request.parameters.sessionToken.trim()) ||
      '';
    if (!bridgeSessionToken) return false;
    const checkRes = await this.bridgeClient.executeNative({
      requestId: `verify-${request.executionId}`,
      capability: 'FILE_SYSTEM',
      action: 'READ_DIRECTORY',
      target: { rawTarget: request.target, resolvedPath: primaryPath },
      parameters: {},
      authorization: { userId: request.requestedBy || 'user', sessionToken: bridgeSessionToken, riskLevel: 'LOW' },
      timestamp: new Date().toISOString(),
    });
    return checkRes.status === 'COMPLETED';
  }

  describe(request: ExecutionRequest): string {
    const path = this.pathResolver.resolve(request.target);
    return `File System Adapter: ${request.action} on ${path}`;
  }
}
