# Nova AI — Chat → LLM → Agent Tool Calling → Windows NativeBridge Audit

**Date:** 2026-12-29  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only Audit (no source files modified)

## Executive Summary

**Overall Verdict:** **PARTIAL (Chat disconnected from backend tools in Electron Desktop)**

- The **backend** (`DynamicToolEngine` → `UnifiedToolRegistry`) and **Windows `NativeBridgeServer`** contain **genuine, real Windows system execution** (CPU, RAM, OS telemetry, and `tasklist.exe` / `psutil` process listing).
- However, the **Electron Desktop Chat UI** (`realConversationEngine.ts`) currently reads `localStorage.getItem('nova_auth_token')`, which is **always `null`** in Electron because `BackendAuthManager` stores JWTs strictly in main-process memory.
- Consequently, Chat requests from Electron receive HTTP `401` from `/api/v1/inference/stream` and `/api/v1/inference/chat`, and **silently fall back to direct Ollama `POST http://127.0.0.1:11434/api/generate`** — with **zero tools, zero NativeBridge access, and zero warning to the user**, creating a direct risk of LLM-hallucinated system facts.

---

## Capability Matrix

| Capability | Status | Exact File & Function | Evidence |
| --- | --- | --- | --- |
| Chat submission → Backend auth propagation (Electron) | **FAIL** | `apps/frontend/src/features/conversation/services/realConversationEngine.ts` (`executeRealStreamingResponse`, line 82) | Reads `localStorage.getItem('nova_auth_token')`, which is never populated by Electron's `BackendAuthManager` (memory-only tokens). Sends unauthenticated requests → `401` → silent fallback to tool-less Ollama `/api/generate`. |
| Chat `/inference/stream` tool routing | **PARTIAL** | `apps/backend/app/inference/service.py` (`StreamingService.stream_chat`, lines 401–449) | Only routes `SECURITY_VIOLATION`, `MULTI_STEP_TASK`, `DESKTOP_OPERATION`, `FILE_OPERATION`, and `CODE_ANALYSIS` to `agent_engine.execute_plan()`. Ordinary system-info queries can miss tool calling unless classified into those intents. |
| Backend dynamic tool-calling loop (`/inference/chat`) | **PASS** | `apps/backend/app/inference/service.py` (line 158–221), `apps/backend/app/intelligence/dynamic_tool_engine.py` (`DynamicToolEngine.execute_tool_loop`) | Real bounded tool-calling loop (`max_rounds=5`, `time_budget_sec=60.0`), passes tool schemas from `UnifiedToolRegistry`, redacts outputs via `sanitize_and_bound_tool_output()`. |
| NativeBridge startup lifecycle for Chat | **FAIL** | `apps/desktop/src/main.ts` (`nova:swarm:start`) | `NativeBridgeServer` on port `3001` is only started lazily when a **Swarm** run begins, not on Electron startup — so port `3001` is offline for normal Chat requests. |
| Real OS CPU / RAM / platform / uptime | **PASS** | `apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts` (`handleSystemControl`, lines 1368–1396) | Calls real Node `os.cpus()`, `os.totalmem()`, `os.freemem()`, `os.platform()`, `os.arch()`, `os.release()`, `os.uptime()`. Note: backend `_handle_system_control` returns `FAILED` if port `3001` is offline (no mock fallback). |
| Real Windows Hostname | **FAIL** | `apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts` (lines 1368–1396) | Zero occurrences of `os.hostname()` in `nativeBridgeServer.ts`; `resultData` omits hostname entirely. |
| Real Windows Process Listing | **PASS** | `nativeBridgeServer.ts` (`runBoundedProcessEnumeration`, `parseTasklistCsv`) & `unified_tool_registry.py` (`_handle_system_control`, lines 1224–1232) | NativeBridge runs real `tasklist.exe /FO CSV /NH` (8 s timeout, 1 MB buffer, 100-entry cap, PIDs parsed). When NativeBridge is offline, backend falls back to real `psutil.process_iter(["pid", "name"])` capped at 50 entries. |
| Storage Status (`GET_STORAGE_STATUS`) | **FAIL (MOCK)** | `apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts` (lines 1398–1406) | Hardcoded response: `{ drive: 'C:', status: 'ONLINE', isSystemDrive: true }` with zero disk query. |
| UI Transparency / Anti-Fabrication | **FAIL** | `apps/frontend/src/features/conversation/services/realConversationEngine.ts` (lines 193–217) | When backend returns `401`, Step 3 silently invokes Ollama `/api/generate` with no tool-execution badge or disclaimer; any system info text produced by the LLM looks like a real answer despite zero tool execution. |
| Backend `system_control` tool schema | **PASS** | `apps/backend/app/intelligence/unified_tool_registry.py` (line 599) | Enum registers `["GET_ACTIVE_WINDOW", "GET_SYSTEM_INFO", "LIST_PROCESSES", "CLIPBOARD_GET", "CLIPBOARD_SET"]`. |
| `LocalModelProvider.generateResponse` | **PARTIAL (STUB)** | `apps/frontend/src/features/ai-runtime/providers/localModelProvider.ts` (lines 101–113) | Returns hardcoded text `"Local model processed inference request."` (not used by `SwarmLlmPlanner`, which calls native `/api/chat` directly). |

---

## End-to-End Trace of a Chat Request in Electron Desktop

Prompt: *"What is my CPU, RAM, hostname, and running processes?"*

1. **`DashboardPage.tsx` → `useConversation.ts` → `executeRealStreamingResponse()`** (`realConversationEngine.ts:68`)
2. Reads `localStorage.getItem('nova_auth_token')` → **`null`** in Electron Desktop.
3. Sends `POST http://127.0.0.1:8000/api/v1/inference/stream` with **no `Authorization` header** → FastAPI `PermissionChecker("inference:stream")` rejects (`401`).
4. Falls back to `POST http://127.0.0.1:8000/api/v1/inference/chat` with **no `Authorization` header** → rejected (`401`).
5. Silently falls back to `POST http://127.0.0.1:11434/api/generate` (`{ model: "qwen3:8b", prompt, stream: false }`) — **zero tools, zero system prompt, zero NativeBridge call**.
6. Renders the raw LLM text as a normal verified-looking Nova markdown reply.

### What Happens When `/inference/chat` IS Authenticated (Backend Direct)
1. `apps/backend/app/inference/api.py` (`chat_inference`) validates `inference:chat` RBAC permission.
2. `InferenceService.execute_chat()` calls `DynamicToolEngine.execute_tool_loop()` (`tools_enabled=True`).
3. Ollama selects `system_control` with `GET_SYSTEM_INFO` or `LIST_PROCESSES`.
4. `UnifiedToolRegistry._handle_system_control()`:
   - If NativeBridge (`127.0.0.1:3001`) is online → calls `bridge_client.execute_native(...)` with approval token → executes real `os.cpus()` / `os.totalmem()` / `tasklist.exe`.
   - If NativeBridge is offline → `LIST_PROCESSES` uses real `psutil`; `GET_SYSTEM_INFO` returns `status: "FAILED"` (does not fabricate data).
5. Tool results are redacted/bounded (`sanitize_and_bound_tool_output`) and fed back into the LLM for final synthesis.

---

## Mock / Hardcoded / Simulated Findings Summary
1. **`realConversationEngine.ts` (line 193–217):** Silent fallback to tool-less `/api/generate` creates hallucinated/unverified answers indistinguishable from real tool output.
2. **`nativeBridgeServer.ts` (`GET_STORAGE_STATUS`, lines 1398–1406):** Hardcoded `{ drive: 'C:', status: 'ONLINE', isSystemDrive: true }`.
3. **`localModelProvider.ts` (`generateResponse`, lines 101–113):** Stub returning `"Local model processed inference request."`.
4. **`useConversation.ts` (`handleApproveAction`/`handleRejectAction`, lines 155–201):** Also reads `localStorage.getItem('nova_auth_token')`, so inline chat approvals cannot authenticate in Electron Desktop.

## Recommended Remediation Order (Not Implemented — Audit Only)
1. Add a main-process Electron IPC proxy (using `BackendAuthManager.fetchWithAuth`) for `/api/v1/inference/chat` and `/api/v1/inference/stream` so Chat authenticates securely without ever putting JWTs in `localStorage`.
2. Start `NativeBridgeServer` lazily on demand (or at Electron startup) for authenticated Chat tool calls, not only inside `nova:swarm:start`.
3. Add `hostname: os.hostname()` to `NativeBridgeServer`'s `GET_SYSTEM_INFO` `resultData`.
4. Replace the hardcoded `GET_STORAGE_STATUS` stub with a real disk query or return `UNSUPPORTED_CAPABILITY`.
5. Display an explicit warning badge in Chat whenever it falls back to tool-less direct Ollama inference.
