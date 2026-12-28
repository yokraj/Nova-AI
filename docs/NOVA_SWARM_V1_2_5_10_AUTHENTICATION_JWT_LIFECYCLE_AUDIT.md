# Nova AI — V1.2.5.10 Authentication & JWT Lifecycle Audit

**Date:** 2026-12-28  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only (zero source modifications, zero fake JWTs, zero Git operations)  
**Verdict:** **READY WITH GAPS** *(auth endpoints, RBAC, and `memory:read` grant are fully implemented and verified; Electron main-process session store is not yet wired, and a hardcoded placeholder JWT secret was flagged)*

---

## 1. Exact Authentication Endpoint Contracts

Mounted under `/api/v1/auth` (`apps/backend/app/identity/api/auth_router.py`):

| Method & Path | Request Schema | Response | Status |
| --- | --- | --- | ---: |
| `POST /api/v1/auth/register` | `UserRegisterRequest` (`email`, `username`, `password`, `display_name`) | `RegisterResponse` (`id`, `email`, `username`, `display_name`, `role`, `status`, `created_at`) | `201` |
| `POST /api/v1/auth/login` | `UserLoginRequest` (`username_or_email`, `password`) | `LoginResponse` (`access_token`, `refresh_token`, `token_type: "bearer"`) | `200` |
| `POST /api/v1/auth/refresh` | `TokenRefreshRequest` (`refresh_token`) | `LoginResponse` (rotated refresh token + new access token) | `200` |
| `POST /api/v1/auth/logout` | `TokenRefreshRequest` (`refresh_token`) | No body (revokes refresh token) | `204` |

No cookies or CSRF tokens are required; authentication uses `Authorization: Bearer <access_token>`.

---

## 2. JWT Lifecycle & Security Findings

Source: `apps/backend/app/identity/infrastructure/security.py` & `rbac.py`

- **Algorithm:** `HS256`
- **Access token TTL:** **`30 minutes`** (`ACCESS_TOKEN_EXPIRE_MINUTES = 30`)
- **Refresh token TTL:** **`7 days`** (`REFRESH_TOKEN_EXPIRE_DAYS = 7`)
- **Password hashing:** `bcrypt` via `passlib` (`PasswordHasher`)
- **Error responses:**
  - Missing/invalid/expired JWT or missing `sub` → **`401 Unauthorized`** (`"Not authenticated"` / `"Could not validate credentials: ..."` / `"Invalid token claims: subject missing."`)
  - Valid JWT lacking required permission → **`403 Forbidden`** (`"Insufficient permissions to access this resource."`)
- **Local DEBUG loopback fallback (`rbac.py:118-121`):** Only when `settings.DEBUG` is `True` and client IP is `127.0.0.1` / `::1` / `localhost` / `testclient`, falls back to unprivileged `user` role. In non-debug mode (live verified in V1.2.5.9), unauthenticated requests return **`401`**.
- **CRITICAL SECURITY FINDING (`security.py:14`):** `JWT_SECRET_KEY = "NOVA_AI_SECRET_KEY_PLACEHOLDER"` is hardcoded as a placeholder string instead of reading from environment config (`settings`). Must be replaced with an env-loaded CSPRNG secret before any production deployment.

---

## 3. RBAC & `memory:read` Permission Assignment

Source: `apps/backend/app/identity/infrastructure/rbac.py:18-81`

- Both **`admin`** and **`user`** roles include **`"memory:read"`** (as well as `"memory:write"`, `"vector:read"`, `"rag:query"`, `"rag:read"`).
- Therefore any valid, registered normal `user` (or `admin`) receives `memory:read` automatically upon login — no admin elevation required.
- Note: `SwarmMemoryBridge` enforces strictly read-only `GET /api/v1/memory/search` even though the `user` role also has `memory:write`.

---

## 4. Minimal Secure Electron Main-Process Integration Design

```text
React Login UI (no token ever returned)
  → ipcRenderer.invoke('nova:auth:login', { username_or_email, password })
  → Electron main calls POST http://127.0.0.1:8000/api/v1/auth/login
  → Main stores { accessToken, refreshToken } in memory only (never localStorage / IPC)
  → Exposes only { authenticated: boolean } via 'nova:auth:status'
  → On Swarm start, main constructs SwarmMemoryBridge({ baseUrl, authToken: accessToken })
  → On 401, main attempts single-flight POST /api/v1/auth/refresh (deduplicating concurrent refreshes)
  → On logout or app will-quit, main revokes refresh token (best effort) & zeroes in-memory tokens
  → If unauthenticated or backend offline, Swarm proceeds normally with zero memory context
```

---

## 5. Recommended Minimal Implementation Sequence

1. **V1.2.5.11:** Add narrow main-process `BackendAuthManager` (`login`, `logout`, `getStatus`, single-flight `refresh`, `getAccessToken` internal-only) + IPC handlers (`nova:auth:login`, `nova:auth:logout`, `nova:auth:status`).
2. Wire `SwarmMemoryBridge` inside `apps/desktop/src/main.ts` using `authManager.getAccessToken()` when authenticated.
3. Replace hardcoded `JWT_SECRET_KEY` placeholder in `security.py:14` with env-backed configuration (separate security hardening task).
4. Execute live authenticated E2E: Login → `GET /api/v1/memory/search` (`200`) → `SwarmLlmPlanner` (`UNTRUSTED REFERENCE DATA`) → `NativeBridgeServer` → verified result.
