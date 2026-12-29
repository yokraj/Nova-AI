import test from 'node:test';
import assert from 'node:assert/strict';
import { BackendAuthManager } from './backendAuthManager';

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

test('BackendAuthManager starts unauthenticated and rejects non-localhost URLs', () => {
  const mgr = new BackendAuthManager();
  assert.deepEqual(mgr.getStatus(), { authenticated: false });
  assert.equal(mgr.getAccessToken(), undefined);
  assert.throws(() => new BackendAuthManager({ baseUrl: 'https://evil.example.com' }));
});

test('BackendAuthManager login stores tokens in memory only and never discloses them in status', async () => {
  const mgr = new BackendAuthManager({
    fetchFn: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.username_or_email, 'alice');
      assert.equal(body.password, 'pass-123');
      return jsonResponse(200, {
        access_token: 'acc-secret-1',
        refresh_token: 'ref-secret-1',
        token_type: 'bearer',
      });
    },
  });

  const res = await mgr.login('alice', 'pass-123');
  assert.equal(res.ok, true);
  assert.deepEqual(res.status, { authenticated: true, usernameOrEmail: 'alice' });
  assert.equal(JSON.stringify(res).includes('acc-secret-1'), false);
  assert.equal(JSON.stringify(res).includes('ref-secret-1'), false);
  assert.equal(mgr.getAccessToken(), 'acc-secret-1');
});

test('BackendAuthManager rejects invalid credentials without leaking secrets', async () => {
  const mgr = new BackendAuthManager({
    fetchFn: async () => jsonResponse(401, { detail: 'Bad password supersecret' }),
  });
  const res = await mgr.login('alice', 'wrong');
  assert.equal(res.ok, false);
  assert.equal(res.error, 'INVALID_CREDENTIALS');
  assert.equal(res.status.authenticated, false);
  assert.equal(JSON.stringify(res).includes('supersecret'), false);
});

test('BackendAuthManager single-flight refresh rotates both tokens once across concurrent calls', async () => {
  let refreshCalls = 0;
  const mgr = new BackendAuthManager({
    fetchFn: async (url) => {
      if (String(url).endsWith('/login')) {
        return jsonResponse(200, { access_token: 'a1', refresh_token: 'r1', token_type: 'bearer' });
      }
      refreshCalls++;
      await new Promise((r) => setTimeout(r, 20));
      return jsonResponse(200, { access_token: 'a2', refresh_token: 'r2', token_type: 'bearer' });
    },
  });

  await mgr.login('alice', 'pw');
  const [ok1, ok2, ok3] = await Promise.all([mgr.refresh(), mgr.refresh(), mgr.refresh()]);
  assert.equal(ok1, true);
  assert.equal(ok2, true);
  assert.equal(ok3, true);
  assert.equal(refreshCalls, 1);
  assert.equal(mgr.getAccessToken(), 'a2');
});

test('BackendAuthManager refreshes once on 401 and never refreshes on 403', async () => {
  let refreshCalls = 0;
  let dataCalls = 0;
  const mgr = new BackendAuthManager({
    fetchFn: async (url, init) => {
      const s = String(url);
      if (s.endsWith('/login')) {
        return jsonResponse(200, { access_token: 'a1', refresh_token: 'r1', token_type: 'bearer' });
      }
      if (s.endsWith('/refresh')) {
        refreshCalls++;
        return jsonResponse(200, { access_token: 'a2', refresh_token: 'r2', token_type: 'bearer' });
      }
      if (s.includes('/forbidden')) {
        return jsonResponse(403, { detail: 'Forbidden' });
      }
      dataCalls++;
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      return auth === 'Bearer a2' ? jsonResponse(200, { ok: true }) : jsonResponse(401, { detail: 'Expired' });
    },
  });

  await mgr.login('alice', 'pw');
  const okRes = await mgr.fetchWithAuth('/api/v1/memory/search?query=test&limit=5');
  assert.equal(okRes.status, 200);
  assert.equal(refreshCalls, 1);
  assert.equal(dataCalls, 2);

  // 403 must never trigger refresh
  const forbRes = await mgr.fetchWithAuth('/api/v1/forbidden');
  assert.equal(forbRes.status, 403);
  assert.equal(refreshCalls, 1);
});

test('BackendAuthManager clears session on failed refresh and offline logout', async () => {
  const mgr = new BackendAuthManager({
    fetchFn: async (url) => {
      if (String(url).endsWith('/login')) {
        return jsonResponse(200, { access_token: 'a1', refresh_token: 'r1', token_type: 'bearer' });
      }
      if (String(url).endsWith('/refresh')) {
        return jsonResponse(401, { detail: 'Revoked' });
      }
      throw new Error('ECONNREFUSED');
    },
  });

  await mgr.login('alice', 'pw');
  assert.equal(await mgr.refresh(), false);
  assert.equal(mgr.getStatus().authenticated, false);
  assert.equal(mgr.getAccessToken(), undefined);

  await mgr.login('alice', 'pw');
  const out = await mgr.logout();
  assert.equal(out.ok, true);
  assert.equal(out.status.authenticated, false);
  assert.equal(mgr.getAccessToken(), undefined);
});

test('SwarmMemoryBridge wired through BackendAuthManager refreshes on 401, skips refresh on 403, and keeps tokens private', async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { SwarmMemoryBridge } = require('./swarmRuntime.cjs') as {
    SwarmMemoryBridge: new (options?: Record<string, unknown>) => {
      searchReadOnly: (query: string) => Promise<{
        ok: boolean;
        items: Array<{ id: string; content: string; untrustedReference: boolean }>;
        error?: string;
      }>;
    };
  };

  let refreshCalls = 0;
  let mode: '401-then-200' | '403' | 'offline' = '401-then-200';
  const mgr = new BackendAuthManager({
    fetchFn: async (url, init) => {
      const s = String(url);
      if (s.endsWith('/login')) {
        return jsonResponse(200, { access_token: 'acc-1', refresh_token: 'ref-1', token_type: 'bearer' });
      }
      if (s.endsWith('/refresh')) {
        refreshCalls++;
        return jsonResponse(200, { access_token: 'acc-2', refresh_token: 'ref-2', token_type: 'bearer' });
      }
      if (mode === 'offline') throw new Error('ECONNREFUSED');
      if (mode === '403') return jsonResponse(403, { detail: 'Forbidden' });
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      if (auth !== 'Bearer acc-2') return jsonResponse(401, { detail: 'Expired' });
      return {
        ok: true,
        status: 200,
        json: async () =>
          Array.from({ length: 7 }, (_, i) => ({
            id: `m-${i}`,
            content: 'R'.repeat(400),
          })),
      } as Response;
    },
  });

  await mgr.login('alice', 'pw');
  const bridge = new SwarmMemoryBridge({
    baseUrl: 'http://127.0.0.1:8000',
    limit: 5,
    maxTextLength: 300,
    fetchFn: (url: string, init?: RequestInit) => {
      const parsed = new URL(url);
      return mgr.fetchWithAuth(`${parsed.pathname}${parsed.search}`, init);
    },
  });

  // 1. 401 -> single refresh -> retry -> bounded untrusted results (zero token leakage)
  const okRes = await bridge.searchReadOnly('architecture');
  assert.equal(okRes.ok, true);
  assert.equal(refreshCalls, 1);
  assert.equal(okRes.items.length, 5);
  assert.equal(okRes.items[0].content.length, 300);
  assert.equal(okRes.items[0].untrustedReference, true);
  assert.equal(JSON.stringify(okRes).includes('acc-2'), false);
  assert.equal(JSON.stringify(okRes).includes('ref-2'), false);

  // 2. 403 -> fail closed, MUST NOT trigger refresh
  mode = '403';
  const forbRes = await bridge.searchReadOnly('forbidden');
  assert.equal(forbRes.ok, false);
  assert.equal(forbRes.error, 'MEMORY_HTTP_403');
  assert.equal(refreshCalls, 1);

  // 3. Offline -> graceful MEMORY_UNAVAILABLE
  mode = 'offline';
  const offRes = await bridge.searchReadOnly('offline');
  assert.equal(offRes.ok, false);
  assert.equal(offRes.error, 'MEMORY_UNAVAILABLE');
  assert.deepEqual(offRes.items, []);
});

test('BackendAuthManager register validates input, succeeds cleanly, and maps duplicate 409', async () => {
  let calls = 0;
  const mgr = new BackendAuthManager({
    fetchFn: async (_url, init) => {
      calls++;
      const body = JSON.parse(String(init?.body));
      assert.equal(body.email, 'user@example.com');
      assert.equal(body.username, 'nova_user');
      assert.equal(body.display_name, 'Nova User');
      return calls === 1
        ? jsonResponse(201, { id: 'u1', email: body.email, username: body.username })
        : jsonResponse(409, { detail: 'Already exists' });
    },
  });

  // Invalid input rejected locally before hitting network
  const bad = await mgr.register({ email: 'bad', username: '', password: '123' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'INVALID_REGISTRATION_INPUT');
  assert.equal(calls, 0);

  // Valid registration succeeds (does not auto-login or store tokens)
  const ok = await mgr.register({
    email: 'user@example.com',
    username: 'nova_user',
    displayName: 'Nova User',
    password: 'StrongPassword!1',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.status.authenticated, false);
  assert.equal(mgr.getAccessToken(), undefined);

  // Duplicate registration returns ACCOUNT_EXISTS
  const dup = await mgr.register({
    email: 'user@example.com',
    username: 'nova_user',
    displayName: 'Nova User',
    password: 'StrongPassword!1',
  });
  assert.equal(dup.ok, false);
  assert.equal(dup.error, 'ACCOUNT_EXISTS');
});

test('BackendAuthManager fetchWithAuth honors external AbortSignal without refreshing', async () => {
  let refreshCount = 0;
  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/v1/auth/login')) {
      return new Response(
        JSON.stringify({ access_token: 'acc-1', refresh_token: 'ref-1' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/api/v1/auth/refresh')) {
      refreshCount += 1;
      return new Response(
        JSON.stringify({ access_token: 'acc-2', refresh_token: 'ref-2' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Promise<Response>((_resolve, reject) => {
      const sig = init?.signal;
      if (sig?.aborted) {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
        return;
      }
      sig?.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  }) as typeof fetch;

  const mgr = new BackendAuthManager({ baseUrl: 'http://127.0.0.1:8000', fetchFn: mockFetch, timeoutMs: 5000 });
  const loggedIn = await mgr.login('user@example.com', 'password123');
  assert.equal(loggedIn.ok, true);

  const ext = new AbortController();
  const promise = mgr.fetchWithAuth('/api/v1/inference/stream', { method: 'POST' }, { signal: ext.signal });
  setTimeout(() => ext.abort(), 15);
  await assert.rejects(promise, (err: Error) => err.name === 'AbortError');
  assert.equal(refreshCount, 0);
});
