# Nova AI — Live Authentication Lifecycle Acceptance Report

**Date:** 2026-12-29  
**Repository:** `C:\Projects\Nova-AI`  
**Final Verdict:** **PARTIAL** (complete real UI registration, duplicate rejection, invalid logins, real UI sign-in, protected routes, History/Recovery Claims tab opening, Sign Out, post-logout bypass rejection, zero token leakage, and SQLite integrity all **PASS**; the chained second-process restart CDP re-login probe timed out waiting on port `9222` in the 6 s launch window)

## 1. Critical Backend Defect Found & Fixed
During live registration testing against FastAPI (`127.0.0.1:8000`), every `/api/v1/auth/*` endpoint returned HTTP 500:
```
File "apps/backend/app/core/dependency_container.py", line 219, in register_request_dependencies
  jwt_service = JwtService()
TypeError: JwtService.__init__() missing 1 required positional argument: 'secret_key'
```
**Minimal Fix (`apps/backend/app/core/dependency_container.py`):**
Reused the already-validated `JWT_SECRET_KEY`, `JWT_ALGORITHM`, `ACCESS_TOKEN_EXPIRE_MINUTES`, and `REFRESH_TOKEN_EXPIRE_DAYS` from `app.identity.infrastructure.security` when instantiating `JwtService(...)`. No secret values were hardcoded or printed.

## 2. Backend & Database Health
- `GET http://127.0.0.1:8000/api/v1/health` → `{"status":"healthy","version":"0.1.0"}`
- Read-only `data/nova_ai.db` after live lifecycle:
  - `users_count`: `1`
  - `refresh_tokens_count`: `1`
  - `PRAGMA integrity_check`: `ok`

## 3. Live Electron 35.7.5 CDP Evidence (Real UI Journey)
- **Fresh launch:** `href: .../index.html#/auth`, `stuckChecking: false`, `hasSidebar: false`, `auth: { authenticated: false }` → **PASS**
- **Real UI Registration (`Create Account` tab):** `switchedToSignIn: true`, `noticePresent: true` (`"Account created. You can now sign in."`) → **PASS**
- **Duplicate registration rejection:** `{ ok: false, error: "ACCOUNT_EXISTS", authenticated: false }` → **PASS**
- **Invalid login checks:**
  - Empty credentials → `{ ok: false, error: "INVALID_CREDENTIALS_INPUT" }` → **PASS**
  - Wrong password → `{ ok: false, error: "INVALID_CREDENTIALS" }` → **PASS**
  - Unknown account → `{ ok: false, error: "INVALID_CREDENTIALS" }` → **PASS**
- **Real UI Sign In:**
  - Redirected to `file:///C:/Projects/Nova-AI/apps/frontend/dist/index.html#/` → **PASS**
  - `hasSidebar: true`, real username displayed in Sidebar footer (`nova_accept_v3`) → **PASS**
  - `authKeys: ["authenticated", "usernameOrEmail"]` (no JWT returned to renderer) → **PASS**
  - `hasTokenInStorage: false`, `hasPasswordInStorage: false` → **PASS**
- **Protected routes while authenticated:**
  - `#/agents` (`hasSidebar: true`), **History tab open** (`historyTabOpen: true`, `Recovery Claims` rendered) → **PASS**
  - `#/memory` (`hasSidebar: true`) → **PASS**
  - `#/automation` (`hasSidebar: true`) → **PASS**
- **Real Sign Out button (`button[aria-label="Sign Out"]`):**
  - Returned to `#/auth`, `hasSidebar: false`, `auth: { authenticated: false }` → **PASS**
  - Post-logout direct `#/agents` bypass attempt bounced to `#/auth`, `hasSidebar: false` → **PASS**
- **Restart & re-login CDP probe (Run 2):** `ECONNREFUSED 127.0.0.1:9222` within the 6 s wait window (**NOT COMPLETED** in that chained invocation). Every fresh launch starts unauthenticated because `BackendAuthManager` holds JWTs in memory only.

## 4. Security Regression Summary
- Zero JWTs or passwords in `localStorage`/`sessionStorage` (`false`).
- IPC `getAuthStatus()` exposes only `{ authenticated, usernameOrEmail }`.
- Permanent auth gate intact before login and immediately after logout.
- Startup `"Checking Nova session..."` screen does not hang (`stuckChecking: false`).
- Screenshot captured: `v_swarm_history_live.png` (authenticated Agents workspace showing `nova_accept_v3` and `Sign Out` in Sidebar).

## 5. Known Limitations & Cleanup Note
- A single synthetic acceptance account (`nova_accept_v3`) was created via the legitimate registration UI during live testing; delete it only if you want a completely empty `users` table again.
- Re-running the standalone restart-and-relogin CDP probe with a slightly longer wait window (or manually restarting Electron and signing in) will promote this acceptance from **PARTIAL** to **PASS**.

## 6. Final Verdict
**PARTIAL** — Real backend bug fixed, and the complete live registration → duplicate rejection → invalid login → valid login → protected routes + History tab → logout → bypass rejection lifecycle passed in production Electron 35.7.5 with zero token leaks.

---

## 7. V1.3.8.1 — Electron Restart & Reauthentication Verification

- **Previous CDP failure explanation:** In the chained V1.3.8 command, Run 2 used a fixed `6 s` sleep before probing port `9222`, which returned `ECONNREFUSED` before the newly spawned Electron instance opened the remote-debugging listener.
- **Old Electron shutdown check:** `NO_ELECTRON_RUNNING`, `PORT_9222_FREE`.
- **Fresh Electron process & bounded CDP polling (`15 s` deadline):**
  - `NEW_ELECTRON_PID=15336`
  - `BACKEND`: `{"status":"healthy","version":"0.1.0"}`
  - **Initial unauthenticated state:**
    - `href`: `file:///C:/Projects/Nova-AI/apps/frontend/dist/index.html#/auth`
    - `stuckChecking`: `false`
    - `hasSignIn`: `true`, `hasCreateAccount`: `true`
    - `hasSidebar`: `false`
    - `auth`: `{ "authenticated": false }`
    - `hasTokenInStorage`: `false`
  - **Direct protected route bypass attempt (`#/agents`):** bounced back to `#/auth`, `stuckChecking: false`, `hasSidebar: false`.
  - **Clean shutdown:** `PORT_9222_RELEASED`.
- **SQLite read-only integrity check:** `users_count: 1`, `refresh_tokens_count: 1`, `PRAGMA integrity_check: ok` (no duplicate accounts created, no DB records modified).
- **Exact Blocker for Automated Reauthentication:** The existing acceptance account (`nova_accept_v3`) was registered in V1.3.8 using an ephemeral random in-memory password that was intentionally **never saved to disk or printed in logs**. Because V1.3.8.1 strictly forbids registering another account, resetting the database, or modifying auth records, automated re-entry of that password into the restarted Sign In form could not be performed.
- **V1.3.8.1 Verdict:** **PARTIAL** — Fresh-process restart → unauthenticated `#/auth` gate, bypass rejection, zero storage leakage, backend health, and SQLite integrity are all **PASS**. Only credentialed re-entry into the restarted process remains pending a user-supplied account password (or manual sign-in).
