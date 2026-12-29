# Nova AI — Startup Authentication Loading Hang Fix Report

**Date:** 2026-12-29  
**Repository:** `C:\Projects\Nova-AI`  
**Final Verdict:** **PASS** (for unauthenticated startup, direct route bypass guard, backend-offline transition, IPC timeout/error fallback, builds, and all 44/44 unit tests; credentialed login/restart round-trip remains unavailable because FastAPI at `127.0.0.1:8000` is offline and `data/nova_ai.db` has `0` users)

## 1. Exact Root Causes Identified
1. **Main-process navigation guard reload loop (`apps/desktop/src/main.ts`):**
   - `did-navigate-in-page` called `win.loadFile(target.file, { hash: '/auth' })` (full page reload) on `file://` in-page hash changes and `win.loadURL('${target.url}#/auth')` on HTTP dev mode (which uses `BrowserRouter`, not `HashRouter`).
   - In dev mode, `BrowserRouter` ignored `#/auth`, rendered `/` → `<RequireAuth>` → `"Checking Nova session..."` → navigated to `/auth` (clearing hash) → `did-navigate-in-page` reloaded `#/auth` in a loop.
   - In production `file://` mode, live CDP reproduced `location.hash = '#/agents'` leaving the window stuck on `"Checking Nova session..."` (`stuckChecking: true`) while `win.loadFile` reloaded the renderer.
2. **Unbounded session check in `RequireAuth.tsx`:**
   - `window.novaDesktop.getAuthStatus()` had no timeout and no `try/catch` around synchronous throws, so any stalled or throwing IPC call could leave `"Checking Nova session..."` visible indefinitely.

## 2. Files Modified
- `apps/frontend/src/routes/RequireAuth.tsx`
- `apps/desktop/src/main.ts`
- `apps/frontend/src/pages/AuthPage.tsx`

No authentication security boundaries, `BackendAuthManager`, recovery engine, or dashboard layouts were modified.

## 3. Fix Details
1. **`RequireAuth.tsx`:**
   - Added a bounded `AUTH_CHECK_TIMEOUT_MS = 3000` timeout with `clearTimeout` cleanup on unmount/settlement.
   - Wrapped `window.novaDesktop.getAuthStatus()` in `try/catch` and handled rejected promises.
   - Always fails closed on timeout/error/unauthenticated (clears `useAuthStore`, transitions to `unauthenticated`, redirects to `/auth` with optional `authError` in navigation state — never grants dashboard access).
2. **`main.ts`:**
   - Fixed `createMainWindow()` to load `${base}${initialPath}` for HTTP dev (`BrowserRouter`) while preserving `win.loadFile(target.file, { hash: initialPath })` for `file://` production (`HashRouter`).
   - Updated `did-navigate-in-page` to inspect `new URL(url)` properly for both `file:` (hash) and `http:` (pathname), and redirect in-place via `executeJavaScript(...)` instead of triggering a full `win.loadFile`/`win.loadURL` reload loop.
   - Wrapped `nova:auth:status` IPC handler in `try/catch` so it always resolves safely (`{ authenticated: false }` on error).
3. **`AuthPage.tsx`:**
   - Reads optional `location.state?.authError` and surfaces it in the existing error banner when redirected after an IPC timeout/error.

## 4. Before / After Live Electron 35.7.5 CDP Evidence

### Before Fix (Direct Route Attempt `#/agents`)
```json
{
  "afterBypass": {
    "href": "file:///C:/Projects/Nova-AI/apps/frontend/dist/index.html#/agents",
    "stuckChecking": true,
    "hasSidebar": false
  }
}
```

### After Fix (Fresh Launch + Direct Route Attempt `#/agents`)
```json
{
  "initial": {
    "href": "file:///C:/Projects/Nova-AI/apps/frontend/dist/index.html#/auth",
    "stuckChecking": false,
    "hasSignIn": true,
    "hasCreateAccount": true,
    "hasSidebar": false
  },
  "afterBypass": {
    "href": "file:///C:/Projects/Nova-AI/apps/frontend/dist/index.html#/auth",
    "stuckChecking": false,
    "hasSidebar": false
  },
  "authStatus": {
    "authenticated": false
  },
  "hasTokenInStorage": false
}
```

## 5. Build & Regression Test Results
- **Desktop build & bundle:** PASS (`tsc -p tsconfig.json`, `bundle-swarm.cjs` → `dist/swarmRuntime.cjs`, `327.5kb`)
- **Frontend typecheck & build:** PASS (`tsc --noEmit`, `vite build` in `12.32s`)
- **Desktop & Swarm unit tests:** **44/44 PASS** (`shortcutManager.test.js`, `swarmRunner.test.js`, `backendAuthManager.test.js`, `swarmHistoryStore.test.js`, `623.72ms`)
- **Auth security invariants:** Permanent gate intact, `hasSidebar: false`, `hasTokenInStorage: false`, main-process-only tokens preserved.

## 6. Known Limitations
- Credentialed login/logout/authenticated-restart UI tests were not executed live because the FastAPI backend (`127.0.0.1:8000`) is offline and `data/nova_ai.db` contains `0` registered users (no auth bypass or fabricated credentials used).

## 7. Final Verdict
**PASS** — Both root causes (`did-navigate-in-page` full reload loop and unbounded `RequireAuth` session check) are fixed, proven with before/after live Electron 35.7.5 CDP evidence, and all builds plus 44/44 automated tests pass.
