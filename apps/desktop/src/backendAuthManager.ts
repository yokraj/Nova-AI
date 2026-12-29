export interface BackendAuthStatus {
  authenticated: boolean;
  usernameOrEmail?: string;
}

export interface BackendAuthResult {
  ok: boolean;
  status: BackendAuthStatus;
  error?: string;
}

export interface BackendAuthManagerOptions {
  baseUrl?: string;
  timeoutMs?: number;
  logoutTimeoutMs?: number;
  fetchFn?: typeof fetch;
}

const DEFAULT_LOCAL_BASE_URL = 'http://127.0.0.1:8000';
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_LOGOUT_TIMEOUT_MS = 2000;

/**
 * Trusted Electron main-process FastAPI authentication & JWT lifecycle manager.
 *
 * Security invariants:
 * - Access and refresh tokens remain exclusively in main-process memory.
 * - Starts unauthenticated on every restart (no token persistence).
 * - Never logs or returns passwords, access tokens, refresh tokens, or raw errors.
 * - Backend URL is fixed to localhost (never accepts renderer-supplied URLs).
 * - Single-flight refresh prevents concurrent refresh-token races.
 * - Retries HTTP 401 once after refresh; never refreshes on HTTP 403.
 */
export class BackendAuthManager {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly logoutTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  private accessToken: string | null = null;
  private refreshToken: string | null = null;
  private usernameOrEmail: string | null = null;
  private refreshInFlight: Promise<boolean> | null = null;

  constructor(options: BackendAuthManagerOptions = {}) {
    const candidate = (options.baseUrl ?? DEFAULT_LOCAL_BASE_URL).replace(/\/+$/, '');
    const parsed = new URL(candidate);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      throw new Error('BackendAuthManager only permits localhost backend URLs.');
    }
    this.baseUrl = `${parsed.protocol}//${parsed.host}`;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.logoutTimeoutMs = options.logoutTimeoutMs ?? DEFAULT_LOGOUT_TIMEOUT_MS;
    this.fetchImpl = options.fetchFn ?? fetch;
  }

  getStatus(): BackendAuthStatus {
    if (!this.accessToken) {
      return { authenticated: false };
    }
    return {
      authenticated: true,
      usernameOrEmail: this.usernameOrEmail ?? undefined,
    };
  }

  /** Internal main-process-only accessor. Never expose via IPC. */
  getAccessToken(): string | undefined {
    return this.accessToken ?? undefined;
  }

  private clearSession(): void {
    this.accessToken = null;
    this.refreshToken = null;
    this.usernameOrEmail = null;
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    externalSignal?: AbortSignal
  ): Promise<Response> {
    const controller = new AbortController();
    let onExternalAbort: (() => void) | undefined;
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        onExternalAbort = () => controller.abort();
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      return await this.fetchImpl(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
      if (externalSignal && onExternalAbort) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  async register(input: {
    email: string;
    username: string;
    password: string;
    displayName?: string;
  }): Promise<BackendAuthResult> {
    const email = typeof input?.email === 'string' ? input.email.trim() : '';
    const username = typeof input?.username === 'string' ? input.username.trim() : '';
    const password = typeof input?.password === 'string' ? input.password : '';
    const displayName =
      typeof input?.displayName === 'string' && input.displayName.trim()
        ? input.displayName.trim()
        : username;

    if (!email || !email.includes('@') || !username || password.length < 8) {
      return { ok: false, status: this.getStatus(), error: 'INVALID_REGISTRATION_INPUT' };
    }

    try {
      const res = await this.fetchWithTimeout(
        `${this.baseUrl}/api/v1/auth/register`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            email,
            username,
            password,
            display_name: displayName,
          }),
        },
        this.timeoutMs
      );

      if (res.status === 409) {
        return { ok: false, status: this.getStatus(), error: 'ACCOUNT_EXISTS' };
      }
      if (res.status === 400 || res.status === 422) {
        return { ok: false, status: this.getStatus(), error: 'REGISTRATION_REJECTED' };
      }
      if (!res.ok) {
        return { ok: false, status: this.getStatus(), error: `AUTH_HTTP_${res.status}` };
      }

      return { ok: true, status: this.getStatus() };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { ok: false, status: this.getStatus(), error: 'BACKEND_TIMEOUT' };
      }
      return { ok: false, status: this.getStatus(), error: 'BACKEND_UNAVAILABLE' };
    }
  }

  async login(usernameOrEmail: string, password: string): Promise<BackendAuthResult> {
    const user = typeof usernameOrEmail === 'string' ? usernameOrEmail.trim() : '';
    const pass = typeof password === 'string' ? password : '';
    if (!user || !pass) {
      return { ok: false, status: this.getStatus(), error: 'INVALID_CREDENTIALS_INPUT' };
    }

    try {
      const res = await this.fetchWithTimeout(
        `${this.baseUrl}/api/v1/auth/login`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ username_or_email: user, password: pass }),
        },
        this.timeoutMs
      );

      if (res.status === 401 || res.status === 403) {
        this.clearSession();
        return { ok: false, status: this.getStatus(), error: 'INVALID_CREDENTIALS' };
      }
      if (!res.ok) {
        return { ok: false, status: this.getStatus(), error: `AUTH_HTTP_${res.status}` };
      }

      const data = (await res.json()) as Record<string, unknown>;
      const access = typeof data?.access_token === 'string' ? data.access_token.trim() : '';
      const refresh = typeof data?.refresh_token === 'string' ? data.refresh_token.trim() : '';
      if (!access || !refresh) {
        this.clearSession();
        return { ok: false, status: this.getStatus(), error: 'MALFORMED_AUTH_RESPONSE' };
      }

      this.accessToken = access;
      this.refreshToken = refresh;
      this.usernameOrEmail = user;
      return { ok: true, status: this.getStatus() };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { ok: false, status: this.getStatus(), error: 'BACKEND_TIMEOUT' };
      }
      return { ok: false, status: this.getStatus(), error: 'BACKEND_UNAVAILABLE' };
    }
  }

  /**
   * Single-flight refresh token rotation.
   * Concurrent callers share the same in-flight promise so only one refresh request runs.
   */
  async refresh(): Promise<boolean> {
    if (!this.refreshToken) {
      this.clearSession();
      return false;
    }
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }

    const tokenToRotate = this.refreshToken;
    this.refreshInFlight = (async () => {
      try {
        const res = await this.fetchWithTimeout(
          `${this.baseUrl}/api/v1/auth/refresh`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ refresh_token: tokenToRotate }),
          },
          this.timeoutMs
        );
        if (!res.ok) {
          this.clearSession();
          return false;
        }
        const data = (await res.json()) as Record<string, unknown>;
        const nextAccess = typeof data?.access_token === 'string' ? data.access_token.trim() : '';
        const nextRefresh = typeof data?.refresh_token === 'string' ? data.refresh_token.trim() : '';
        if (!nextAccess || !nextRefresh) {
          this.clearSession();
          return false;
        }
        this.accessToken = nextAccess;
        this.refreshToken = nextRefresh;
        return true;
      } catch {
        this.clearSession();
        return false;
      } finally {
        this.refreshInFlight = null;
      }
    })();

    return this.refreshInFlight;
  }

  /**
   * Main-process-only authenticated fetch helper.
   * - Never exposed directly to the renderer.
   * - Refreshes once on HTTP 401 and retries once.
   * - Never refreshes on HTTP 403.
   */
  async fetchWithAuth(
    relativePath: string,
    init: RequestInit = {},
    options?: { timeoutMs?: number; signal?: AbortSignal }
  ): Promise<Response> {
    if (typeof relativePath !== 'string' || !relativePath.startsWith('/')) {
      throw new Error('fetchWithAuth requires a relative path starting with "/".');
    }
    const url = `${this.baseUrl}${relativePath}`;
    const timeoutMs =
      typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
        ? options.timeoutMs
        : this.timeoutMs;
    const externalSignal = options?.signal;
    const makeHeaders = (token: string | null): Record<string, string> => {
      const base = (init.headers && typeof init.headers === 'object' && !Array.isArray(init.headers))
        ? { ...(init.headers as Record<string, string>) }
        : {};
      if (token) {
        base['Authorization'] = `Bearer ${token}`;
      }
      return base;
    };

    const firstRes = await this.fetchWithTimeout(
      url,
      { ...init, headers: makeHeaders(this.accessToken) },
      timeoutMs,
      externalSignal
    );

    if (externalSignal?.aborted || firstRes.status === 403 || firstRes.status !== 401) {
      return firstRes;
    }

    const refreshed = await this.refresh();
    if (externalSignal?.aborted || !refreshed || !this.accessToken) {
      return firstRes;
    }

    return this.fetchWithTimeout(
      url,
      { ...init, headers: makeHeaders(this.accessToken) },
      timeoutMs,
      externalSignal
    );
  }

  async logout(): Promise<BackendAuthResult> {
    const tokenToRevoke = this.refreshToken;
    // Always clear local tokens even if revocation fails or backend is offline
    this.clearSession();
    if (tokenToRevoke) {
      try {
        await this.fetchWithTimeout(
          `${this.baseUrl}/api/v1/auth/logout`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refresh_token: tokenToRevoke }),
          },
          this.logoutTimeoutMs
        );
      } catch {
        // Best-effort revocation; local session is already cleared
      }
    }
    return { ok: true, status: this.getStatus() };
  }

  /** Non-blocking cleanup for app shutdown. */
  dispose(): void {
    const tokenToRevoke = this.refreshToken;
    this.clearSession();
    if (tokenToRevoke) {
      void this.fetchWithTimeout(
        `${this.baseUrl}/api/v1/auth/logout`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: tokenToRevoke }),
        },
        this.logoutTimeoutMs
      ).catch(() => {});
    }
  }
}
