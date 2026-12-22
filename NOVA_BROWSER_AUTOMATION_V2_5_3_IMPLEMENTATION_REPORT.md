# Nova Browser Automation V2.5.3 — Scheduled Agent & Browser Workflow Integration Report

**Date:** 2026-12-22  
**Repository:** `C:\Projects\Nova-AI`  
**Scope:** Connect `ProactiveSchedulerService` (V2.5.2) to `AgentExecutionEngine` and the shared `BrowserWorkflowExecutor.get_instance()` (V2.4.2) with lifecycle synchronization, crash-window/restart recovery, and strict owner isolation.

---

## 1. Exact Files Changed

| File | Change Summary |
|---|---|
| `apps/backend/app/ai/automation/proactive_scheduler.py` | Added `dispatch_run()`, `dispatch_claimed_runs()`, `resume_scheduled_run()`, `cancel_scheduled_run()`, `reconcile_active_runs()`, `recover_interrupted_runs()`, and `_apply_report_to_run()`. Updated `_poll_loop()` to run `recover_interrupted_runs()`, `reconcile_active_runs()`, and `dispatch_claimed_runs()`. Scoped `recover_stale_claims()` to `CLAIMED` runs with no `workflow_id`/`agent_plan_id` so interrupted associated runs are reconciled by `recover_interrupted_runs()`. |
| `apps/backend/app/api/v1/schedules_router.py` | Updated `POST /api/v1/schedules/{schedule_id}/cancel` to propagate cancellation to active `ScheduledTaskRunModel` and its linked `BrowserWorkflowExecution` / `AgentExecutionEngine` task. |
| `apps/backend/tests/test_scheduler_dispatch_v2_5_3.py` | Added 4 comprehensive test functions covering browser & non-browser dispatch, association persistence, duplicate prevention, approval/auth pauses, explicit approval resume, failure & cancellation propagation, restart recovery, crash-window backfill, cross-user isolation, and checkpoint integrity. |

---

## 2. Actual Dispatch, Association & Crash-Window Strategy

1. **Pre-Execution Association (Closing the Crash Window):**
   - `dispatch_run()` loads the `ScheduledTaskRunModel` (`CLAIMED`) and `ScheduledTaskModel`, verifies `sched.owner_user_id == run.owner_user_id`, and derives `owner_user_id` exclusively from the persisted schedule.
   - It runs `engine.understand_task(sched.goal)` and `plan = engine.create_plan(sched.goal, analysis)`.
   - For `TaskIntent.BROWSER_WORKFLOW`, it pre-creates the `BrowserWorkflowExecution` via shared `BrowserWorkflowExecutor.get_instance().create_workflow(..., user_id=owner_user_id, agent_plan_id=plan.plan_id)` **before** executing any browser step, and atomically updates `scheduled_task_runs` (`status='RUNNING'`, `agent_plan_id=plan.plan_id`, `workflow_id=wf.workflow_id`, `started_at_utc=now`) via conditional `UPDATE ... WHERE status='CLAIMED'`.
   - `engine.execute_plan(plan, user_id=owner_user_id)` then reuses that exact pre-associated workflow via `get_workflow_by_agent_plan(plan.plan_id, owner_user_id)`.
2. **Crash-Window Recovery:**
   - If a crash occurs after `agent_plan_id` is persisted on the run (and `create_workflow` checkpointed on disk) before `workflow_id` is saved, `recover_interrupted_runs()` resolves `executor.get_workflow_by_agent_plan(run.agent_plan_id, run.owner_user_id)` and backfills `run.workflow_id`.
   - Interrupted `RUNNING` workflows (normalized to `PAUSED` by `load_workflow()`) are resumed **only** if the current step is `idempotent and not consequential`. Interrupted non-idempotent/consequential steps and interrupted non-browser runs transition safely to `FAILED` without blind retry.

---

## 3. Lifecycle Synchronization & Security

- **`_apply_report_to_run()`** synchronizes `AWAITING_APPROVAL` (with `approval_id`), `AWAITING_AUTH`, `PAUSED`/`RUNNING`, `COMPLETED` (requires `status == "SUCCEEDED"` and `verified == True`), `CANCELLED`, and `FAILED` (preserving `final_output` failure details).
- `active_run_id` remains held while `RUNNING`, `AWAITING_APPROVAL`, or `AWAITING_AUTH`, and is cleared only upon terminal `COMPLETED`, `FAILED`, or `CANCELLED`.
- `resume_scheduled_run()` and `cancel_scheduled_run()` enforce `run.owner_user_id == user_id` (`PermissionError` on mismatch) and preserve single-use `ServerApprovalManager` tokens.

---

## 4. Focused Test Commands & Actual Results

**Command executed:**
```powershell
cd C:\Projects\Nova-AI\apps\backend; C:\Projects\Nova-AI\apps\backend\.venv\Scripts\python.exe -m pytest tests/test_schedules_v2_5_1.py tests/test_scheduler_engine_v2_5_2.py tests/test_scheduler_dispatch_v2_5_3.py -v --tb=short
```
**Result:** `16 passed, 2 warnings in 31.31s` (exit code `0`):
- `tests/test_schedules_v2_5_1.py`: 5 passed
- `tests/test_scheduler_engine_v2_5_2.py`: 7 passed
- `tests/test_scheduler_dispatch_v2_5_3.py`: 4 passed (`test_1_and_3_and_4`, `test_2`, `test_5_6_7_8_11`, `test_9_and_10`)

---

## 5. Verified vs. Untested Scenarios & Remaining Limitations

- **Verified (with mocked `UnifiedToolRegistry.execute_tool` for browser steps):** Scheduled browser & non-browser dispatch, association persistence, duplicate dispatch prevention, approval & auth pauses, explicit approval resume, failure & cancellation propagation, restart recovery & crash-window backfill, cross-user `PermissionError`, and checkpoint secret redaction.
- **Not Tested in V2.5.3:** Live Chrome CDP execution under the scheduler loop (covered in V2.4/V2.4.2), user-scoped WebSocket notifications, and Mission Control schedule UI (both scoped to **V2.5.4**).
- **Guarantee Boundary:** Exactly-once external browser side-effect execution cannot be guaranteed across hard process crashes mid-HTTP/CDP call; Nova fails safely by blocking automatic retries on interrupted non-idempotent/consequential steps.
