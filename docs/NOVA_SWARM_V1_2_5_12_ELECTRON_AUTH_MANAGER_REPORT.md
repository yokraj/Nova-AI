# Nova AI — Swarm V1.2.5.12 Electron Main-Process Authentication Manager Report

**Date:** 2026-12-28  
**Repository:** `C:\Projects\Nova-AI`  
**Git operations:** None (per request)  
**Verdict:** **PASS** *(implementation, IPC boundary, security invariants, builds, and 19/19 desktop unit tests PASS; live credentialed login explicitly reported as NOT TESTED since no production credentials were fabricated)*

---

## 1. Files Created / Modified

1. `apps/desktop/src/backendAuthManager.ts` *(new)*
   - Main-process-only `BackendAuthManager` storing `accessToken`, `refreshToken`, and `usernameOrEmail` exclusively in memory (starts unauthenticated on every restart; zero persistence).
   - Fixed localhost base URL (`http://127.0.0.1:8000`; constructor rejects non-localhost URLs).
   - Uses exact backend schemas: `POST /api/v1/auth/login` (`{ username_or_email, password }`), `POST /api/v1/auth/refresh` (`{ refresh_token }`), `POST /api/v1/auth/logout` (`{ refresh_token }`).
   - Single-flight `refresh()` deduplicates concurrent callers and rotates both stored tokens atomically.
   - `fetchWithAuth(relativePath, init)` (internal main-process only — never exposed via IPC) refreshes once and retries once on HTTP `401`, never refreshes on HTTP `403`.
   - `logout()` and non-blocking `dispose()` clear in-memory tokens unconditionally even if the backend is offline.
2. `apps/desktop/src/main.ts`
   - Added `nova:auth:status`, `nova:auth:login`, and `nova:auth:logout` guarded by `isAuthorizedSender(event)`.
   - Never returns raw JWTs, passwords, or backend exception strings over IPC.
   - Calls `backendAuth.dispose()` in `app.on('will-quit')`.
3. `apps/desktop/src/preload.ts` & `apps/frontend/src/features/companion/types/desktopBridge.ts`
   - Exposed narrow `getAuthStatus()`, `login(usernameOrEmail, password)`, and `logout()` methods with strict string-type checks.
4. `apps/desktop/src/backendAuthManager.test.ts` *(new)* & `apps/desktop/package.json`
   - Added 6 focused test cases (wired into `npm test`).

---

## 2. IPC Surface Exposed to Renderer

| Preload Method | IPC Channel | Returns | Exposes Tokens? |
| --- | --- | --- | --- |
| `getAuthStatus()` | `nova:auth:status` | `{ authenticated, usernameOrEmail? }` | **NO** |
| `login(user, pass)` | `nova:auth:login` | `{ ok, status, error? }` | **NO** |
| `logout()` | `nova:auth:logout` | `{ ok, status, error? }` | **NO** |

No generic authenticated HTTP proxy is exposed to the renderer.

---

## 3. Verification Results

- **Desktop build & Swarm bundle:** `tsc.cmd -p tsconfig.json && node scripts/bundle-swarm.cjs` → `dist\swarmRuntime.cjs` (`285.6kb`, `132ms`) — **PASS**
- **Desktop unit tests (mocked HTTP):** **`19 passed, 0 failed`** (`461.04 ms`) — **PASS**
  - Covers unauthenticated start, localhost URL enforcement, login non-disclosure, invalid credentials without leakage, single-flight concurrent refresh rotation, `401` refresh + single retry, `403` without refresh, revoked refresh clearing session, and offline logout clearing tokens.
- **Frontend TypeScript:** `tsc.cmd --noEmit` — **PASS** (exit code `0`)
- **Frontend Vite build:** `vite.cmd build` — **PASS** (`✓ built in 13.45s`)
- **Live credentialed login test:** **NOT TESTED** (no production credentials hardcoded or fabricated).

---

## 4. Remaining Limitations

- `SwarmMemoryBridge` is intentionally not yet wired into `main.ts` (scheduled for the next integration step).
- No Git operations; no secrets/passwords/JWTs printed.
