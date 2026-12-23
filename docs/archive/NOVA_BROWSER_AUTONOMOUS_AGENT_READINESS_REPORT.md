# Nova Browser Automation V2.2 — Autonomous Agent Integration Readiness Audit

**Audit Date:** 2026-12-22  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only Audit

---

## Verdict: **PARTIALLY READY**

Browser Automation V2/V2.1 already provides authenticated APIs, durable checkpoints, login-aware pausing, concurrent workflow isolation, and Mission Control controls. However, **two core autonomous-agent bridges are not yet wired**: (1) `AgentExecutionEngine.create_plan()` recognizes `TaskIntent.BROWSER_WORKFLOW` in `understand_task()` but does **not** route it into `BrowserWorkflowExecutor`, and (2) Nova has **no persistent background/proactive cron scheduler** running on backend boot (`main.py` lifespan only boots `RuntimeKernel`).

---

## 1. Direct Answers to Audit Questions (with Exact File & Function References)

| Question | Status | Exact Evidence |
|---|---|---|
| **Can Nova's planner recognize a browser task and route it to `BrowserWorkflowExecutor`?** | **PARTIAL** | `AgentExecutionEngine.understand_task()` ([agent_execution_engine.py:251-257](file:///C:/Projects/Nova-AI/apps/backend/app/intelligence/agent_execution_engine.py#L251-L257)) classifies browser prompts as `TaskIntent.BROWSER_WORKFLOW`, **but** `AgentExecutionEngine.create_plan()` ([L353-L595](file:///C:/Projects/Nova-AI/apps/backend/app/intelligence/agent_execution_engine.py#L353-L595)) has no `TaskIntent.BROWSER_WORKFLOW` branch and produces 0 steps instead of delegating to `BrowserWorkflowExecutor`. |
| **Can scheduled tasks initiate browser workflows safely?** | **MISSING** | `MissionScheduler` ([mission_scheduler.py:9-32](file:///C:/Projects/Nova-AI/apps/backend/app/ai/mission/mission_scheduler.py#L9-L32)) is an in-memory queue dispatcher, `AutomationScheduler` ([automation_scheduler.py:11-22](file:///C:/Projects/Nova-AI/apps/backend/app/ai/automation/automation_scheduler.py#L11-L22)) is a timeout wrapper, and `main.py` lifespan ([L45-L75](file:///C:/Projects/Nova-AI/apps/backend/app/main.py#L45-L75)) starts no persistent cron/proactive scheduler. No persisted schedule table or owner-bound scheduled trigger exists. |
| **Can long-running workflows survive backend restarts?** | **IMPLEMENTED** | `BrowserWorkflowExecutor._save_checkpoint()`, `load_workflow()`, and `list_workflows()` ([browser_workflow.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/automation/browser_workflow.py)) persist JSON checkpoints in `DurableCheckpointStore` (`data/checkpoints/browser_v2`) and normalize interrupted `RUNNING` states to `PAUSED` on restart. |
| **Can workflows pause for login, approval, or user input and resume correctly?** | **IMPLEMENTED** | `detect_auth_or_challenge()` transitions to `AWAITING_AUTH`, `ServerApprovalManager` transitions to `AWAITING_APPROVAL`, `pause()`/`resume()` persist and restore steps cleanly. |
| **Can multiple workflows execute without sharing user or approval state?** | **IMPLEMENTED** | `BrowserWorkflowExecution` tracks per-workflow `owner_user_id` (`_assert_owner`), `BrowserController._BROWSER_AUTH_SCOPE` uses a coroutine-local `ContextVar`, and `ServerApprovalManager` binds `appr_*` tokens to `(user_id, tool_name, arguments_hash)`. |
| **Can the user inspect, pause, resume, and cancel autonomous browser tasks?** | **IMPLEMENTED (for V2.1)** | Authenticated `/api/v1/browser-workflows/*` ([browser_workflows_router.py](file:///C:/Projects/Nova-AI/apps/backend/app/api/v1/browser_workflows_router.py)) + [BrowserWorkflowPanel.tsx](file:///C:/Projects/Nova-AI/apps/frontend/src/features/missions/components/BrowserWorkflowPanel.tsx) + [SecurityApprovalBanner.tsx](file:///C:/Projects/Nova-AI/apps/frontend/src/features/dashboard/components/SecurityApprovalBanner.tsx). |

---

## 2. Capability Summary Matrix

- **Implemented:**
  - `BrowserWorkflowExecutor` (`start`, `pause`, `resume`, `cancel`, `load_workflow`, `list_workflows`).
  - `UnifiedToolRegistry` browser tools (`browser_navigate`, `browser_observe`, `browser_extract`, `browser_tabs`, `browser_fill_form`, `browser_submit_form`, `browser_download`).
  - `ServerApprovalManager` single-use tokens, `WorkspaceSecurityGuard`, `resolve_and_validate_browser_url`, and `sanitize_untrusted_web_payload`.
  - Authenticated `/api/v1/browser-workflows/*` REST API + Mission Control `BrowserWorkflowPanel`.
- **Partially Implemented:**
  - `AgentExecutionEngine` recognizes `TaskIntent.BROWSER_WORKFLOW` in `understand_task()` but does not execute/route it in `create_plan()` / `execute_plan()`.
  - `BrowserWorkflowPanel` live UI rendering in a running Vite + FastAPI browser session is not yet runtime-tested.
- **Missing:**
  - Persistent background/proactive scheduler (DB-backed cron/interval triggers with owner binding + Alembic migration).
  - LLM-assisted dynamic browser re-planning when rule-based `plan_browser_task()` encounters unknown page layouts (bounded by RTX 3050 6GB VRAM swapping between `qwen3:4b` and `moondream:latest`).
  - Real-time per-user WebSocket workflow updates (current `/ws/dashboard` `"workflows"` channel is global, not user-scoped).

---

## 3. Security & Resource Constraints

1. **No Uncontrolled Background Browser Actions:** Scheduled/autonomous runs MUST inherit the creating user's `owner_user_id`, halt in `AWAITING_APPROVAL` for consequential actions (`browser_submit_form`, `browser_download`, etc.), and never auto-approve.
2. **Untrusted Web Content:** `sanitize_untrusted_web_payload()` must stay enforced when `AgentExecutionEngine` or an LLM consumes `extracted_results` / `bodyText`.
3. **Hardware Constraints (RTX 3050 6GB / 16GB RAM):** `qwen3:4b` (`2500 MiB`) + `moondream:latest` (`1740 MiB`) require sequential VRAM eviction via `app.inference.gpu_scheduler.plan_eviction()` if visual grounding is added to autonomous browser loops.

---

## 4. Recommended Minimal Implementation Sequence (V2.2)

1. **Wire `AgentExecutionEngine` -> `BrowserWorkflowExecutor`:** Handle `TaskIntent.BROWSER_WORKFLOW` in `create_plan()` / `execute_plan()` (passing authenticated `user_id` and preserving `AWAITING_APPROVAL` / `AWAITING_AUTH` pauses).
2. **Add Persistent Scheduled Browser Tasks (only if background execution is desired):** Add a DB-backed schedule table (Alembic migration) + lightweight async ticker in `main.py` lifespan that creates owner-bound `BrowserWorkflowExecutor` runs (never bypassing `ServerApprovalManager`).
3. **Scope `/ws/dashboard` workflow events per `user_id`** (optional enhancement over current authenticated polling).

---

## 5. Focused Tests Required for Next Phase (V2.2)

1. `AgentExecutionEngine.execute_plan()` routing a `TaskIntent.BROWSER_WORKFLOW` prompt end-to-end through `BrowserWorkflowExecutor` with `user_id` ownership preserved.
2. Consequential step inside agent-routed browser task pausing at `AWAITING_APPROVAL` and resuming only with valid single-use `ServerApprovalManager` token.
3. Untrusted webpage injection inside agent-synthesized output remaining sanitized/isolated.
4. (If scheduler added) Scheduled browser workflow persisting across restart, triggering for owner only, and halting cleanly at `AWAITING_APPROVAL`.
