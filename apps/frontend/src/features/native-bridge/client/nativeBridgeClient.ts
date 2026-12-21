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

  async executeNative(request: NativeBridgeRequest): Promise<NativeBridgeResponse> {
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

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);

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

      clearTimeout(timeoutId);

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

      return await response.json();
    } catch (err: any) {
      clearTimeout(timeoutId);

      const isTimeout = err?.name === 'AbortError';
      return {
        requestId: request.requestId,
        status: isTimeout ? 'TIMEOUT' : 'FAILED',
        verification: 'VERIFICATION_FAILED',
        message: isTimeout ? 'Native bridge execution timed out after 10s.' : `Native bridge connection unreachable: ${err?.message}`,
        durationSeconds: 0.1,
        errorReason: isTimeout ? 'TIMEOUT' : 'BRIDGE_UNREACHABLE',
        timestamp: new Date().toISOString(),
      };
    }
  }

  async checkConnection(): Promise<boolean> {
    const health = await this.healthCheck();
    return health.healthy;
  }
}
