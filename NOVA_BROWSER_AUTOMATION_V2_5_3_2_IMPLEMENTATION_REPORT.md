# Nova Browser Automation V2.5.3.2 — Scheduled Workflow Crash Recovery Fix Report

**Date:** 2026-12-22  
**Repository:** `C:\Projects\Nova-AI`  
**Scope:** Close the V2.5.3 scheduled-dispatch crash window identified in `NOVA_BROWSER_AUTOMATION_V2_5_3_1_CRASH_WINDOW_AUDIT.md`.

---

## 1. Exact Files Changed

| File | Change Summary |
|---|---|
| `apps/backend/app/ai/automation/browser_workflow.py` | Added `scheduled_run_id: Optional[str] = None` to `BrowserWorkflowExecution`, persisted/restored it in `world_state_references` (`_save_checkpoint()` / `load_workflow()`), added `scheduled_run_id` parameter to `create_workflow()` and `start()`, and added owner-scoped `get_workflow_by_scheduled_run(scheduled_run_id, user_id)`. |
| `apps/backend/app/ai/automation/proactive_scheduler.py` | Reordered `dispatch_run()` so conditional `CLAIMED -> RUNNING` + `agent_plan_id` commits **before** `create_workflow()`, reconciled existing workflows by `scheduled_run_id` / `agent_plan_id` before creating new ones, persisted `workflow_id` immediately before `execute_plan()`, and updated `recover_interrupted_runs()` to handle Scenarios A–E with `scheduled_run_id` fallback and fail-closed safety. |
| `apps/backend/tests/test_crash_recovery_v2_5_3_2.py` | Added 4 focused test functions covering crash before workflow creation, crash after checkpoint creation / `scheduled_run_id` recovery & repeated recovery idempotency, concurrent dispatch race prevention, legacy checkpoint compatibility, cross-user isolation, and approval/auth pause recovery. |

---

## 2. Crash Scenarios Addressed (A–E)

- **Scenario A (`CLAIMED`, no `agent_plan_id`/`workflow_id`):** Checks `get_workflow_by_scheduled_run()` first; if none exists, marks `FAILED` and clears `active_run_id` without blind retry.
- **Scenario B (`RUNNING` with `agent_plan_id`, `workflow_id=None`, no checkpoint):** Fails closed (`FAILED`, clears `active_run_id`).
- **Scenario C (Checkpoint exists with `scheduled_run_id`, DB `workflow_id=None`):** Discovers the checkpoint via `get_workflow_by_scheduled_run()` (or `get_workflow_by_agent_plan()`), backfills `workflow_id` (and `agent_plan_id`), and reconciles/resumes safely if `PENDING` (0 attempts) or `PAUSED` on an idempotent non-consequential step.
- **Scenarios D & E (Both associations exist; workflow `RUNNING`/`PAUSED`/`AWAITING_APPROVAL`/`AWAITING_AUTH`/`COMPLETED`/`FAILED`):** Syncs terminal and awaiting states directly; resumes `PAUSED` only when `cur_step.idempotent and not cur_step.consequential`; fails closed on interrupted non-idempotent/consequential steps.
- **Concurrency:** Only one dispatcher can win the conditional `UPDATE scheduled_task_runs SET status='RUNNING', agent_plan_id=... WHERE id=... AND status='CLAIMED' AND agent_plan_id IS NULL AND workflow_id IS NULL` before `create_workflow()` is ever invoked.

---

## 3. Focused Test Commands & Actual Results

**Command executed:**
```powershell
cd C:\Projects\Nova-AI\apps\backend; C:\Projects\Nova-AI\apps\backend\.venv\Scripts\python.exe -m pytest tests/test_schedules_v2_5_1.py tests/test_scheduler_engine_v2_5_2.py tests/test_scheduler_dispatch_v2_5_3.py tests/test_crash_recovery_v2_5_3_2.py -v --tb=short
```
**Result:** `20 passed, 2 warnings in 39.29s` (exit code `0`):
- `tests/test_schedules_v2_5_1.py`: 5 passed
- `tests/test_scheduler_engine_v2_5_2.py`: 7 passed
- `tests/test_scheduler_dispatch_v2_5_3.py`: 4 passed
- `tests/test_crash_recovery_v2_5_3_2.py`: 4 passed

---

## 4. Remaining Limitations & Unverified Scenarios

- Exactly-once external browser side effects are not claimed if a hard crash occurs mid-external HTTP/CDP call; interrupted non-idempotent/consequential steps fail closed.
- User-scoped WebSocket notifications and Mission Control `SchedulePanel` UI remain for **V2.5.4**.
- Full backend `pytest` suite and live Chrome CDP under the scheduler loop were not executed in this focused task.
