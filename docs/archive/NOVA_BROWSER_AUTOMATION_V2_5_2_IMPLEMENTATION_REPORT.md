# Nova Browser Automation V2.5.2 — Durable Scheduler Engine Report

**Date:** 2026-12-22  
**Repository:** `C:\Projects\Nova-AI`  
**Scope:** Application-scoped `ProactiveSchedulerService` for durable due-schedule discovery, transactional `next_run_at_utc` advancement, missed-run & overlap policies, atomic DB claiming, and stale `CLAIMED` recovery (without V2.5.3 external dispatch yet).

---

## 1. Exact Files Changed

| File | Change Summary |
|---|---|
| `apps/backend/app/ai/automation/proactive_scheduler.py` | Created `ProactiveSchedulerService` with `get_instance()` / `reset_instance()`, idempotent `start()` / `stop()`, `discover_due_schedules()`, `claim_pending_runs()`, `recover_stale_claims()`, and `poll_and_claim_once()`. |
| `apps/backend/app/main.py` | Integrated `ProactiveSchedulerService.get_instance().start()` (non-blocking) after `kernel.boot()` and `stop()` before `kernel.shutdown()` in FastAPI `lifespan()`. |
| `apps/backend/tests/test_scheduler_engine_v2_5_2.py` | Added 7 focused tests covering due discovery, `ONCE` terminal advancement, concurrent pollers & atomic claiming, restart idempotency, all missed-run policies, all overlap policies, stale `CLAIMED` recovery, pause/cancel/DST advancement, and idempotent startup/shutdown. |

---

## 2. Transaction & Claiming Strategy

1. **Transactional Due Discovery & `next_run_at_utc` Advancement:**
   - `discover_due_schedules()` queries `ACTIVE` schedules with `next_run_at_utc <= now_utc`.
   - Computes `next_run_at_utc` using `compute_next_run_utc()` (or marks `ONCE` schedules `COMPLETED` with `next_run_at_utc = None`) and issues an optimistic conditional `UPDATE`:
     `WHERE id = :id AND status = 'ACTIVE' AND next_run_at_utc = :expected_next`.
   - If `rowcount == 0`, another concurrent poller already advanced the slot, so the poller skips it.
   - Creates `ScheduledTaskRunModel` inside a savepoint (`begin_nested()`) using deterministic `idempotency_key = f"{sched.id}:{due_at.isoformat()}"`; `IntegrityError` is caught cleanly so duplicate runs cannot be persisted.
2. **Missed-Run & Overlap Policies:**
   - Missed occurrences (`now_utc - due_at > missed_grace_seconds`) apply `SKIP` (records `SKIPPED`), `RUN_ONCE_CATCHUP` (coalesces missed window into one `PENDING` run and advances `next_run_at_utc` past `now_utc`), or `FAIL` (records `FAILED` without executing).
   - Active-run overlaps (`active_run_id IS NOT NULL`) apply `SKIP_IF_RUNNING` (records `SKIPPED`), `QUEUE` (preserves at most one `PENDING` run), or `ALLOW` (permits concurrent `PENDING` runs).
3. **Atomic Database-Backed Claiming:**
   - `claim_pending_runs()` selects `PENDING` runs, acquires `scheduled_tasks.active_run_id = run.id` conditionally (`WHERE active_run_id IS NULL`) when `overlap_policy != 'ALLOW'`, and atomically transitions the run via `UPDATE ... WHERE id = :run_id AND status = 'PENDING'` inside a savepoint.

---

## 3. Recovery Behavior & Execution Guarantees

- **Stale `CLAIMED` Recovery:** `recover_stale_claims()` finds runs stuck in `CLAIMED` beyond `stale_claim_timeout_seconds` and transitions them to `FAILED` (`"Stale CLAIMED run recovered after interruption; external execution status unknown, so automatic retry was blocked."`), clearing `active_run_id` rather than blindly retrying unknown external side effects.
- **Guarantee Boundary:** V2.5.2 guarantees **durable schedule discovery and atomic run claiming** at the database layer. It does **not** claim exactly-once external execution; V2.5.3 will integrate `AgentExecutionEngine` and `BrowserWorkflowExecutor.get_instance()` dispatch and checkpoint reconciliation.

---

## 4. Multi-Worker Limitations & Coordination Strategy

- Within a single application process, `ProactiveSchedulerService.get_instance()` and `asyncio.Lock` make `start()`/`stop()` idempotent.
- Across multiple Uvicorn/FastAPI worker processes, each worker would run its own poll loop; the conditional `UPDATE` on `next_run_at_utc`, `UNIQUE(idempotency_key)`, and conditional `UPDATE` on `PENDING -> CLAIMED` prevent duplicate run creation/claiming, **but** under SQLite (`nova_ai.db`) multi-process concurrent polling can increase `database is locked` contention. Recommended production strategy: run a single scheduler leader (or `workers=1` on SQLite) or add a DB leader-lease table if multi-worker scaling is enabled later.

---

## 5. Focused Test Commands & Actual Results

**Command executed:**
```powershell
cd C:\Projects\Nova-AI\apps\backend; C:\Projects\Nova-AI\apps\backend\.venv\Scripts\python.exe -m pytest tests/test_schedules_v2_5_1.py tests/test_scheduler_engine_v2_5_2.py -v --tb=short
```
**Result:** `12 passed, 2 warnings in 25.61s` (exit code `0`):
- `tests/test_schedules_v2_5_1.py`: 5 passed (V2.5.1 regression)
- `tests/test_scheduler_engine_v2_5_2.py`: 7 passed (`test_1` through `test_9`)
- **Warnings:** `PytestDeprecationWarning` (`asyncio_default_fixture_loop_scope` unset), `PytestRemovedIn10Warning` (`anyio`), and `StarletteDeprecationWarning` (`httpx` / `TestClient`).

---

## 6. Remaining Risks & Next Step

- Dispatching `CLAIMED` runs to `AgentExecutionEngine` / `BrowserWorkflowExecutor.get_instance()` and reconciling `AWAITING_APPROVAL` / `AWAITING_AUTH` / `COMPLETED` / `FAILED` states remains for **V2.5.3**.
