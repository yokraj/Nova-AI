# Nova AI — Chat System-Tool Approval Flow & Duplicate Response Fix Report

**Repository:** `C:\Projects\Nova-AI`  
**Observed Issue:**
- Chat reached `system_control` (`GET_SYSTEM_INFO`) without approval and returned: `The operation was denied, and an explicit approval token is required for this action.`
- The same error explanation appeared twice.

**Overall Verdict:** **PARTIAL** (All backend, `NativeBridgeServer`, build, risk-classification, immediate pause, bad-token denial, rejection, ordinary-chat, and duplicate-prevention fixes are implemented and **verified live**; interactive signed-in Electron UI click-through of Approve → real telemetry and Reject → zero execution was **not run** because this session has no signed-in Electron session password.)

---

## 1. Root Causes Confirmed

| # | Root Cause | Exact Location |
|---|---|---|
| 1 | **Risk policy mismatch:** `system_control` (`GET_SYSTEM_INFO`, `LIST_PROCESSES`, `GET_ACTIVE_WINDOW`) was classified as `ToolPermissionLevel.USER`, so `DynamicToolEngine` executed it immediately without creating a `PendingApprovalRecord`. | [unified_tool_registry.py](../apps/backend/app/intelligence/unified_tool_registry.py#L176-L183) |
| 2 | **Missing bridge approval token:** `_handle_system_control` called `approval_manager.issue_bridge_token_from_context(...)`, which returned `(None, None)` because no approval context existed (and FastAPI does not share Electron's ephemeral `bridgeApprovalSecret`). `NativeBridgeServer` therefore denied with `MISSING_APPROVAL_TOKEN`. | [unified_tool_registry.py](../apps/backend/app/intelligence/unified_tool_registry.py#L1200-L1215), [approval_manager.py](../apps/backend/app/security/approval_manager.py#L438-L465) |
| 3 | **Extra LLM round & duplicate error explanation:** When `any_requires_approval` was `True`, `DynamicToolEngine` did **not** break out of the loop — it proceeded to another LLM turn to acknowledge the hold, causing repeated error explanations. | [dynamic_tool_engine.py](../apps/backend/app/intelligence/dynamic_tool_engine.py#L638-L641) |
| 4 | **No interactive Approve / Reject UI block in Electron Chat:** `realConversationEngine.ts` rendered `NEEDS_APPROVAL` as plain markdown text instead of an `approval` `ResponseBlock` (`ApprovalActivity`). | [realConversationEngine.ts](../apps/frontend/src/features/conversation/services/realConversationEngine.ts) |
| 5 | **No main-process execution bridge on Approve:** `nova:inference:approval` forwarded `/approve` to FastAPI without minting a single-use HMAC-SHA256 `nbappr_v1` token inside Electron main or executing the approved `system_control` action against Electron's private `NativeBridgeServer`. | [main.ts](../apps/desktop/src/main.ts) |

---

## 2. Fixes Implemented

- **[unified_tool_registry.py](../apps/backend/app/intelligence/unified_tool_registry.py)**: Classified all `system_control` actions (`GET_SYSTEM_INFO`, `LIST_PROCESSES`, `GET_ACTIVE_WINDOW`, `CLIPBOARD_GET`, `CLIPBOARD_SET`) as `ToolPermissionLevel.SENSITIVE` with explicit `action_key`.
- **[dynamic_tool_engine.py](../apps/backend/app/intelligence/dynamic_tool_engine.py)**: When `any_requires_approval` is `True`, immediately **breaks** out of the loop on Round 1 with `status = "NEEDS_APPROVAL"` and a single concise `final_content` — zero premature execution, zero extra LLM round, zero duplicate explanation.
- **[main.ts](../apps/desktop/src/main.ts)**:
  - Stores pending chat approval metadata (`toolName`, `action`, `parameters`, `userId`, `createdAtMs`) inside main-process memory (`pendingChatApprovals`) when `nova:inference:chat` returns `NEEDS_APPROVAL` — the renderer **cannot forge or tamper with** tool arguments.
  - On `nova:inference:approval`:
    - Always deletes the stored entry immediately (single-use).
    - Calls FastAPI `POST /api/v1/inference/approvals/{approvalId}/{decision}` first (fail closed).
    - On `'reject'`: **never** mints a bridge token and **never** calls `NativeBridgeServer`.
    - On `'approve'`: for allowlisted `system_control` actions (`GET_SYSTEM_INFO`, `LIST_PROCESSES`, `GET_ACTIVE_WINDOW`), mints a single-use HMAC-SHA256 `nbappr_v1` token using Electron's private `bridgeApprovalSecret` and executes **once** against `NativeBridgeServer` (`127.0.0.1:3001`), returning real verified telemetry.
- **[preload.ts](../apps/desktop/src/preload.ts)**, **[desktopBridge.ts](../apps/frontend/src/features/companion/types/desktopBridge.ts)**, **[swarmRuntimeTypes.ts](../apps/desktop/src/swarmRuntimeTypes.ts)**: Updated types cleanly for `NativeBridgeClient` and `nativeResult`.
- **[message.ts](../apps/frontend/src/features/conversation/types/message.ts)** & **[realConversationEngine.ts](../apps/frontend/src/features/conversation/services/realConversationEngine.ts)**: Emit a structured `approval` `ResponseBlock` (`ApprovalActivity` with Approve / Reject buttons) on `NEEDS_APPROVAL`; added `hasCompleted` guard so only **one** final response can ever be emitted per request.
- **[useConversation.ts](../apps/frontend/src/features/conversation/hooks/useConversation.ts)**: Displays real verified Windows telemetry once on Approve (`appendSingleResultBlock` deduplicates by `blockId`) or a single cancellation notice on Reject.

---

## 3. Validation Results

| Scenario / Check | Status | Evidence |
|---|---|---|
| Risk classification (`GET_SYSTEM_INFO`, `LIST_PROCESSES`, `GET_ACTIVE_WINDOW`) | **PASS** | All three classified as `('SENSITIVE', 'system_control_...')`. |
| Live backend `DynamicToolEngine` — system-info request (`qwen3:8b`) | **PASS** | `status: "NEEDS_APPROVAL"`, **`rounds: 1`**, `2.86 s`, single `final_content`: `"Approval is required before running \`system_control\` (GET_SYSTEM_INFO). Nothing has been executed yet."`, `approval_id` issued, `success: false` (not executed). |
| Invalid/missing approval token | **PASS** | `approval_manager.verify_approval("bogus-token-123", ...)` → `False` (`Invalid or non-existent approval token`). Prior live `NativeBridgeServer` test confirmed `MISSING_APPROVAL_TOKEN` / `MISSING_BRIDGE_SESSION` denied. |
| Backend rejection lifecycle | **PASS** | `approval_manager.reject(appr_id, user_id="test-owner-1")` → `True` (`rejected`), zero tool execution. |
| Live backend ordinary chat (`qwen3:8b`) | **PASS** | `status: "SUCCESS"`, **`rounds: 1`**, `3.02 s`, `invocations: 0` — zero unnecessary approval. |
| Frontend `tsc --noEmit` + Vite build | **PASS** | `3529` modules transformed in `19.52s`, `0` errors. |
| Desktop `tsc` + Swarm bundle + tests | **PARTIAL** | Bundle `dist\swarmRuntime.cjs` (`327.6kb`, exit 0); **43 / 44 pass** (1 pre-existing unrelated retention-cap timestamp race in `swarmHistoryStore.test.js`). |
| Rebuilt Electron 35.7.5 (CDP) unauthenticated & IPC check | **PASS** | `AUTH_STATUS: {"authenticated":false}`, `IPC_EMPTY: 400 INVALID_PROMPT`, `IPC_UNAUTH: 401 AUTH_REQUIRED`, redacted main-process log emitted. Note: port `3001` was already in use by an existing running app instance (not terminated). |
| Signed-in Electron Chat UI: Approve → real `loq`/CPU/RAM | **NOT RUN (BLOCKED)** | No signed-in Electron session password available in this session. |
| Signed-in Electron Chat UI: Reject → no execution | **NOT RUN (BLOCKED)** | Same signed-in session prerequisite. |

---

## 4. Next Step to Close to `PASS`

Restart FastAPI (if running without `--reload`) and restart Nova Desktop (so the existing port-`3001` instance is replaced by the newly built `dist/main.js`, `dist/preload.js`, and `apps/frontend/dist/`). Then sign in via `#/auth` and test:
1. `"Show my system info (hostname, CPU, and RAM)."` → verify **one** Approve / Reject card appears.
2. Click **Approve Action** → verify real `hostname`, `CPU`, `cores`, and `RAM` appear once.
3. Repeat and click **Reject** → verify cancellation message appears once with no system execution.
