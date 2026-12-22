# Nova Browser Automation V2.4 — Long-running Agent Workflow Lifecycle Integration Report

**Date:** 2026-12-22  
**Repository:** `C:\Projects\Nova-AI`  
**Scope:** Minimal lifecycle integration between `AgentExecutionEngine` and the persistent `BrowserWorkflowExecutor`.

---

## 1. Exact Files Changed

| File | Change Summary |
|---|---|
| `apps/backend/app/ai/automation/browser_workflow.py` | Added `agent_plan_id: Optional[str] = None` to `BrowserWorkflowExecution`; persisted and restored `agent_plan_id` via `world_state_references` in `_save_checkpoint()` and `load_workflow()`; added `_in_flight: set[str]` duplicate-execution/concurrency guard in `resume()` and `_run_from_current()` (`_execute_loop()` extracted); added `get_workflow_by_agent_plan(agent_plan_id, user_id)`. |
| `apps/backend/app/intelligence/agent_execution_engine.py` | Added `workflow_id: Optional[str] = None` and `workflow_state: Optional[str] = None` to `AgentExecutionReport` and `.to_dict()`; added `_build_browser_report(...)` mapping `BrowserWorkflowState` to `AgentExecutionReport` (with `verified=False` unless `COMPLETED`); updated `_execute_browser_workflow_plan(...)` to pass `agent_plan_id=plan.plan_id` and reuse existing `get_workflow_by_agent_plan(plan.plan_id, user_id)` if already started; added `_resolve_browser_workflow()`, `get_browser_task_status()`, `pause_browser_task()`, `resume_browser_task()`, and `cancel_browser_task()` with `user_id` ownership enforcement and `PermissionError` on cross-user access. |
| `apps/backend/app/api/v1/browser_workflows_router.py` | Added `"agentPlanId": wf.agent_plan_id` to `_serialize_workflow(wf)`. |
| `apps/backend/tests/test_browser_automation_v2_4.py` | Created focused V2.4 lifecycle test suite (5 test functions covering requirements 1–10, including 1 live headless Chrome CDP test). |

---

## 2. Lifecycle Behavior Implemented

1. **Agent Task ↔ Browser Workflow Association:**
   - `_execute_browser_workflow_plan(...)` checks `executor.get_workflow_by_agent_plan(plan.plan_id, user_id)` before starting a new workflow, and passes `agent_plan_id=plan.plan_id` when starting one.
   - `BrowserWorkflowExecution.agent_plan_id` is persisted inside `DurableCheckpointStore` (`world_state_references`) so the association survives backend restarts.
   - `AgentExecutionReport` exposes `workflow_id` and `workflow_state` (and includes them in `.to_dict()`), and `_serialize_workflow()` exposes `agentPlanId` on `/api/v1/browser-workflows` responses.

2. **State Synchronization & Completion Semantics:**
   - `_build_browser_report(...)` maps `BrowserWorkflowState` directly to `AgentExecutionReport`.
   - `verified` is set to `False` unless the workflow state is `COMPLETED`, ensuring an agent task is never marked completed while its browser workflow is `PAUSED`, `WAITING_FOR_APPROVAL`, `WAITING_FOR_AUTH`, `CANCELLED`, or `FAILED`.

3. **Agent-Level Lifecycle Controls:**
   - `AgentExecutionEngine` exposes `get_browser_task_status()`, `pause_browser_task()`, `resume_browser_task()`, and `cancel_browser_task()`, resolving either an `agent_plan_id` or a `workflow_id` via `_resolve_browser_workflow()` and delegating to `BrowserWorkflowExecutor`.

4. **Duplicate-Resume & Restart Recovery Prevention:**
   - `BrowserWorkflowExecutor` maintains `_in_flight: set[str]` across `resume()` and `_run_from_current()` (`_execute_loop()`), preventing concurrent or duplicate execution of the same workflow ID.
   - Across restarts, `load_workflow()` restores `BrowserWorkflowExecution` (including `agent_plan_id` and completed steps) from `DurableCheckpointStore` without re-executing already completed steps.

---

## 3. Security & Ownership Checks

- **Authenticated User Ownership:** `_resolve_browser_workflow(plan_or_workflow_id, user_id)` rejects empty/missing `user_id` with `PermissionError`.
- **Cross-User Isolation:** When a `plan_or_workflow_id` does not resolve for the requesting `user_id`, `_resolve_browser_workflow()` checks in-memory workflows (`executor._workflows.values()`) and persisted checkpoints (`bwf_*.json` `world_state_references.agent_plan_id`) to distinguish missing workflows (`KeyError`) from workflows owned by another user (`PermissionError`).
- **Approval & Secret Hygiene:** Consequential browser actions continue to require single-use `ServerApprovalManager` tokens (`appr_*`); login interruptions pause in `WAITING_FOR_AUTH` without storing passwords, cookies, OTPs, or session tokens in checkpoints; extracted webpage content remains marked untrusted.

---

## 4. Focused Verification Results

**Command executed:**
```powershell
cd C:\Projects\Nova-AI\apps\backend; C:\Projects\Nova-AI\apps\backend\.venv\Scripts\python.exe -m pytest tests/test_browser_automation_v2_4.py -v --tb=short
```
**Environment:** Windows 11, Python 3.14.10 (`apps/backend/.venv/Scripts/python.exe`), `pytest-9.2.0` (executed outside the sandbox so live headless Chrome CDP loopback socket `127.0.0.1:9336` could connect).

| Test | Result | Coverage |
|---|---|---|
| `test_1_and_2_association_and_approval_pause_resume` | **PASSED** | Agent plan-to-workflow association, approval-required pause (`WAITING_FOR_APPROVAL`), and resume with `ServerApprovalManager` token |
| `test_3_and_4_auth_pause_restart_recovery_and_no_duplicate_exec` | **PASSED** | Auth-required pause (`WAITING_FOR_AUTH`), simulated backend restart via `DurableCheckpointStore`, recovery without duplicate step execution |
| `test_5_and_7_cancellation_and_cross_user_isolation` | **PASSED** | Cancellation propagation and cross-user isolation (`PermissionError` when `u-bob` accesses `u-alice`'s plan) |
| `test_8_and_9_failure_checkpoint_and_non_browser_regression` | **PASSED** | Failure propagation, checkpoint preservation, and non-browser task regression |
| `test_10_live_chrome_cdp_agent_lifecycle` | **PASSED** | Live headless Chrome CDP integration on port `9336` |

**Summary:** `5 passed, 1 warning in 11.30s` (exit code `0`).

---

## 5. Tested vs. Unverified Behavior

- **Tested & Verified:**
  - All 5 focused tests in `tests/test_browser_automation_v2_4.py` passed after the final edit, including mocked provider lifecycle tests (1–9) and a live headless Chrome CDP lifecycle test (`test_10_live_chrome_cdp_agent_lifecycle`).
- **Not Verified in This Task:**
  - Full backend `pytest` suite (explicitly out of scope).
  - Live FastAPI HTTP server end-to-end calls to `/api/v1/browser-workflows/*` and frontend Mission Control UI rendering/polling.
  - Existing V2.3/V2.1/V1 test suites were not re-run in this session.

---

## 6. Remaining Limitations

- Proactive scheduling and autonomous background task execution remain intentionally unintegrated.
- Frontend Mission Control UI was not modified in V2.4; it receives `agentPlanId` from `/api/v1/browser-workflows` serialization when queried.
