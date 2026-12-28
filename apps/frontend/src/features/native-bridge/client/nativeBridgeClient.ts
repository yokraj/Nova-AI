import { NativeBridgeRequest } from '../types/nativeBridgeRequest';
import { NativeBridgeResponse } from '../types/nativeBridgeResponse';

export class NativeBridgeClient {
  private baseUrl: string;
  private bridgeUrl: string;

  constructor(baseUrl: string = 'http://127.0.0.1:3001') {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.bridgeUrl = `${this.baseUrl}/api/v1/native-execute`;
  }

  getCurrentOrigin(): string {
    if (typeof window !== 'undefined' && window.location && window.location.origin) {
      return window.location.origin;
    }
    return 'http://127.0.0.1:5173';
  }

  async healthCheck(): Promise<{ healthy: boolean; service?: string }> {
    try {
      const res = await fetch(`${this.baseUrl}/health`, {
        method: 'GET',
      });
      if (res.ok) {
        const data = await res.json();
        return { healthy: data.status === 'healthy', service: data.service };
      }
      return { healthy: false };
    } catch {
      return { healthy: false };
    }
  }

  async executeNative(
    request: NativeBridgeRequest,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<NativeBridgeResponse> {
    const token = (request.authorization?.sessionToken || '').trim();
    if (!token) {
      return {
        requestId: request.requestId,
        status: 'DENIED',
        verification: 'VERIFICATION_FAILED',
        message: 'Native Bridge session token missing: unauthenticated client execution is denied.',
        durationSeconds: 0,
        errorReason: 'MISSING_BRIDGE_SESSION',
        timestamp: new Date().toISOString(),
      };
    }

    const externalSignal = options?.signal;
    if (externalSignal?.aborted) {
      return {
        requestId: request.requestId,
        status: 'CANCELLED',
        verification: 'VERIFICATION_FAILED',
        message: 'Native bridge request cancelled before dispatch.',
        durationSeconds: 0,
        errorReason: 'REQUEST_CANCELLED',
        timestamp: new Date().toISOString(),
      };
    }

    const timeoutMs = options?.timeoutMs ?? 10000;
    const controller = new AbortController();
    let timedOut = false;
    let externallyCancelled = false;

    const onExternalAbort = () => {
      externallyCancelled = true;
      controller.abort();
    };
    if (externalSignal) {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    if (typeof timeoutId.unref === 'function') timeoutId.unref();

    try {
      const sanitizedAuth = { ...request.authorization };
      delete (sanitizedAuth as any).sessionToken;
      const sanitizedPayload = { ...request, authorization: sanitizedAuth };

      const response = await fetch(this.bridgeUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Nova-Bridge-Token': token,
        },
        body: JSON.stringify(sanitizedPayload),
        signal: controller.signal,
      });

      if (externallyCancelled || externalSignal?.aborted) {
        return {
          requestId: request.requestId,
          status: 'CANCELLED',
          verification: 'VERIFICATION_FAILED',
          message: 'Native bridge request cancelled.',
          durationSeconds: 0,
          errorReason: 'REQUEST_CANCELLED',
          timestamp: new Date().toISOString(),
        };
      }

      if (!response.ok) {
        let errReason = 'HTTP_ERROR';
        let status: 'DENIED' | 'FAILED' = 'FAILED';
        let message = `Native bridge HTTP error: ${response.statusText}`;
        try {
          const parsed = await response.json();
          if (parsed?.message) message = parsed.message;
          if (parsed?.errorReason) errReason = parsed.errorReason;
        } catch {
          // Ignore non-JSON error body
        }
        if (response.status === 401 || response.status === 403) {
          status = 'DENIED';
          if (errReason === 'HTTP_ERROR') {
            errReason = response.status === 401 ? 'UNAUTHORIZED_BRIDGE_SESSION' : 'DENIED';
          }
        }
        return {
          requestId: request.requestId,
          status,
          verification: 'VERIFICATION_FAILED',
          message,
          durationSeconds: 0.1,
          errorReason: errReason,
          timestamp: new Date().toISOString(),
        };
      }

      const data = await response.json();
      if (externallyCancelled || externalSignal?.aborted) {
        return {
          requestId: request.requestId,
          status: 'CANCELLED',
          verification: 'VERIFICATION_FAILED',
          message: 'Native bridge response discarded after cancellation.',
          durationSeconds: 0,
          errorReason: 'REQUEST_CANCELLED',
          timestamp: new Date().toISOString(),
        };
      }
      return data;
    } catch (err: any) {
      if (externallyCancelled || externalSignal?.aborted) {
        return {
          requestId: request.requestId,
          status: 'CANCELLED',
          verification: 'VERIFICATION_FAILED',
          message: 'Native bridge request cancelled.',
          durationSeconds: 0,
          errorReason: 'REQUEST_CANCELLED',
          timestamp: new Date().toISOString(),
        };
      }
      const isTimeout = timedOut || err?.name === 'AbortError';
      return {
        requestId: request.requestId,
        status: isTimeout ? 'TIMEOUT' : 'FAILED',
        verification: 'VERIFICATION_FAILED',
        message: isTimeout
          ? `Native bridge execution timed out after ${Math.round(timeoutMs / 1000)}s.`
          : `Native bridge connection unreachable: ${err?.message}`,
        durationSeconds: 0.1,
        errorReason: isTimeout ? 'TIMEOUT' : 'BRIDGE_UNREACHABLE',
        timestamp: new Date().toISOString(),
      };
    } finally {
      clearTimeout(timeoutId);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  async checkConnection(): Promise<boolean> {
    const health = await this.healthCheck();
    return health.healthy;
  }
}
