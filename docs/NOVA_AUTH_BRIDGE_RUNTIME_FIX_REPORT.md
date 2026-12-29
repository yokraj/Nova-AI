# Nova AI — Desktop Auth Bridge Runtime Fix Report

**Repository:** `C:\Projects\Nova-AI`  
**Target Error:** `Desktop authentication bridge failed. No unverified response was generated.`  
**Overall Verdict:** **PARTIAL** (Root causes diagnosed, safe redacted diagnostics and inference timeout fixed, builds green, live Electron unauthenticated/invalid-input IPC and live FastAPI 401 rejections **PASS**; authenticated live Electron Chat turn was **not run** because no valid account password is available in this session.)

---

## 1. End-to-End Trace of the 6 Runtime Boundaries

| # | Boundary | File | Findings |
|---|---|---|---|
| 1 | `BackendAuthManager` | [backendAuthManager.ts](../apps/desktop/src/backendAuthManager.ts) | Tokens live solely in main-process memory (`accessToken`, `refreshToken`). `fetchWithAuth()` injects `Authorization: Bearer <token>` and refreshes once on HTTP `401` (never on `403`). **Confirmed defect:** `DEFAULT_TIMEOUT_MS` was hardcoded to **`5000 ms`**, which is too short for `execute_dynamic_tool_loop(..., time_budget_sec=60.0)` + Qwen3:8B tool execution. |
| 2 | Main-process `nova:inference:chat` | [main.ts](../apps/desktop/src/main.ts) | Sender-authorized via `isAuthorizedSender(event)`, verifies `backendAuth.getStatus().authenticated && Boolean(backendAuth.getAccessToken())`, calls `backendAuth.fetchWithAuth('/api/v1/inference/chat', ...)`. **Previously** had zero diagnostic logging, did not pass an inference timeout override, and collapsed `AbortError` into `BACKEND_UNAVAILABLE`. |
| 3 | Preload IPC bridge | [preload.ts](../apps/desktop/src/preload.ts) | Exposes `window.novaDesktop.inferenceChat` (`nova:inference:chat`) and `respondInferenceApproval` (`nova:inference:approval`). **Previously** forwarded `ipcRenderer.invoke` rejections raw (e.g. `No handler registered for 'nova:inference:chat'` if an older Electron instance was running) straight into the renderer's `catch` block. |
| 4 | TypeScript bridge contract | [desktopBridge.ts](../apps/frontend/src/features/companion/types/desktopBridge.ts) | Correctly declares optional `inferenceChat` and `respondInferenceApproval` matching preload return shape `{ ok, status?, data?, error? }`. |
| 5 | Renderer request handling | [realConversationEngine.ts](../apps/frontend/src/features/conversation/services/realConversationEngine.ts) | **Confirmed exact origin of error string:** lines 149–163 `catch {` **silently swallowed the underlying error** and always displayed `Desktop authentication bridge failed. No unverified response was generated.` Any IPC rejection (missing handler on an un-restarted Electron instance, structured-clone failure on `history`, or malformed response) collapsed into that single opaque message. |
| 6 | FastAPI endpoint & RBAC | [api.py](../apps/backend/app/inference/api.py), [rbac.py](../apps/backend/app/identity/infrastructure/rbac.py), [service.py](../apps/backend/app/inference/service.py) | `POST /api/v1/inference/chat` enforces `PermissionChecker("inference:chat")` via `HTTPBearer(auto_error=False)` + HS256 `decode_access_token`. Both `"user"` and `"admin"` roles grant `"inference:chat"`. `execute_dynamic_tool_loop` uses `time_budget_sec=60.0`. |

---

## 2. Root Causes Identified

1. **Opaque renderer `catch` block (`realConversationEngine.ts`)**: Swallowed any rejection from `window.novaDesktop.inferenceChat(...)` (such as `Error: No handler registered for 'nova:inference:chat'` from a stale Electron process, or non-cloneable `history` entries) and displayed `Desktop authentication bridge failed. No unverified response was generated.` without a diagnostic code.
2. **Premature 5-second timeout (`backendAuthManager.ts` → `main.ts`)**: `BackendAuthManager.fetchWithAuth()` enforced `DEFAULT_TIMEOUT_MS = 5000` on `/api/v1/inference/chat`, whereas FastAPI's `DynamicToolEngine` loop budgets `60.0s`.
3. **Missing boundary diagnostics (`main.ts`, `preload.ts`, `realConversationEngine.ts`)**: Neither main process nor preload logged redacted status codes (`authenticated`, `hasAccessToken`, HTTP status, `elapsedMs`, `errName`, `errorCode`).

---

## 3. Minimal Fixes Applied

- [backendAuthManager.ts](../apps/desktop/src/backendAuthManager.ts): Added optional `{ timeoutMs?: number }` third parameter to `fetchWithAuth()` (keeps `5000 ms` default for auth/memory endpoints).
- [main.ts](../apps/desktop/src/main.ts):
  - Passed `{ timeoutMs: 90_000 }` for `/api/v1/inference/chat`.
  - Checked `authStatus.authenticated && hasAccessToken` explicitly.
  - Sanitized `messages` to plain `{ role, content }` objects before JSON serialization.
  - Distinguished `AbortError` → `BACKEND_TIMEOUT` (`504`), `NOT_AUTHENTICATED` → `AUTH_REQUIRED` (`401`), and network failure → `BACKEND_UNAVAILABLE` (`503`).
  - Added redacted diagnostic logging (`[nova:inference:chat]`) — never logs JWTs, passwords, or prompt bodies.
- [preload.ts](../apps/desktop/src/preload.ts):
  - Sanitized `messages` before `ipcRenderer.invoke`.
  - Caught IPC rejections and mapped `No handler registered` → `IPC_HANDLER_MISSING` vs generic `IPC_INVOKE_FAILED` (never throws raw errors or leaks secrets).
- [realConversationEngine.ts](../apps/frontend/src/features/conversation/services/realConversationEngine.ts):
  - Sanitized `history` to plain `{ role, content }`.
  - Guarded against malformed/null `ipcRes`.
  - Added clear user-facing messages for `BACKEND_TIMEOUT`, `IPC_HANDLER_MISSING`, and `IPC_INVOKE_FAILED`.
  - Added safe redacted `console.error('[chat-bridge] inferenceChat threw', { code: safeCode })` in `catch`.
  - Preserved strict fail-closed behavior (**zero** fallback to tool-free direct Ollama).

---

## 4. Verification Results

| Check | Status | Evidence |
|---|---|---|
| FastAPI health & Ollama availability | **PASS** | `http://127.0.0.1:8000/api/v1/health` → `{"status":"healthy","version":"0.1.0"}`; Ollama `http://127.0.0.1:11434/api/tags` → `200`. |
| FastAPI `/api/v1/inference/chat` auth rejection | **PASS** | Missing bearer token → `401`; invalid bearer token (`Bearer invalid.jwt.token`) → `401`. |
| Desktop `tsc` + Swarm bundle | **PASS** | `dist\swarmRuntime.cjs` bundled (`327.6kb`, exit 0). |
| Desktop unit tests | **PARTIAL** | **43 / 44 pass** (`BackendAuthManager`: 8/8 pass; single unrelated pre-existing retention-cap timestamp race in `swarmHistoryStore.test.js`). |
| Frontend `tsc --noEmit` + Vite build | **PASS** | `3529` modules transformed in `15.49s`, 0 errors. |
| Live Electron 35.7.5 (CDP) — Auth status & IPC | **PASS** | `AUTH_STATUS: {"authenticated":false}`; `IPC_TYPES: {"hash":"#/auth","hasChat":"function","hasAppr":"function"}`; `IPC_EMPTY: {"ok":false,"status":400,"error":"INVALID_PROMPT"}`; `IPC_UNAUTH: {"ok":false,"status":401,"error":"AUTH_REQUIRED"}`. |
| Live Electron 35.7.5 — Redacted main-process log | **PASS** | `MAIN_DIAG_LOGS: ["[nova:inference:chat] denied: AUTH_REQUIRED { authenticated: false, hasAccessToken: false }"]` (zero tokens/secrets). |
| Live Electron 35.7.5 — `NativeBridgeServer` lifecycle | **PASS** | Auto-started on `127.0.0.1:3001` on normal launch, stopped cleanly on exit (`PORT_3001_AFTER_EXIT: false`). |
| Authenticated live Electron Chat → FastAPI → `DynamicToolEngine` → `NativeBridgeServer` | **NOT RUN (BLOCKED)** | No authenticated desktop session or valid account password is available to the agent in this session (`nova_accept_v3` was created earlier with an ephemeral unstored password). `RequireAuth` was not bypassed and no extra account was created. |

---

## 5. Next Step to Verify `PASS`

Restart Nova Desktop (so the newly built `dist/main.js`, `dist/preload.js`, and `apps/frontend/dist/` load), sign in via `#/auth` with your account, and send a real Chat prompt (e.g., *"Show my system info"*). If any error occurs, the UI and main-process logs will now show the exact redacted failure code (`IPC_HANDLER_MISSING`, `AUTH_REQUIRED`, `BACKEND_TIMEOUT`, `BACKEND_UNAVAILABLE`, or HTTP status) instead of the opaque bridge message.
