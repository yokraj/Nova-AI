# Nova V2.5.1 — Persistent Schedule Storage & Management Implementation Report

**Date:** 2026-12-22  
**Repository:** `C:\Projects\Nova-AI`  
**Scope:** Durable schedule storage, Alembic migration `0006`, stdlib recurrence calculator, and authenticated `/api/v1/schedules` management APIs (no polling loop or background execution yet).

---

## 1. Exact Files Changed

| File | Change Summary |
|---|---|
| `apps/backend/app/database/models/schedule_model.py` | Added `ScheduledTaskModel` (`scheduled_tasks`), `ScheduledTaskRunModel` (`scheduled_task_runs`), and enums `ScheduleType`, `ScheduleStatus`, `MissedRunPolicy`, `OverlapPolicy`, `ScheduledRunStatus` with `idempotency_key` unique constraint, `CASCADE` FK, UTC timestamps, and indexes. |
| `apps/backend/app/database/models/__init__.py` | Exported `ScheduledTaskModel` and `ScheduledTaskRunModel`. |
| `apps/backend/alembic/versions/0006_create_scheduled_tasks_and_runs_tables.py` | Added Alembic migration `0006_create_scheduled_tasks_and_runs_tables` (revises `0005_baseline_61_table_schema`) with SQLite-compatible `upgrade()` and `downgrade()`. |
| `apps/backend/app/ai/automation/recurrence.py` | Implemented zero-dependency stdlib (`zoneinfo`, `datetime`, `re`) recurrence validator and `compute_next_run_utc()` supporting `ONCE`, `DAILY`, `WEEKLY`, `INTERVAL`, 5-field `CRON`, IANA timezone validation, and DST spring-forward/fall-back handling. |
| `apps/backend/app/api/v1/schedules_router.py` | Implemented authenticated `/api/v1/schedules` router (`POST ""`, `GET ""`, `GET /{schedule_id}`, `PATCH /{schedule_id}`, `POST /{schedule_id}/pause`, `POST /{schedule_id}/resume`, `POST /{schedule_id}/cancel`, `GET /{schedule_id}/runs`) with JWT `user_id` binding, `extra="forbid"` request schemas, cross-user `403` isolation, and `409` active-run edit guard. |
| `apps/backend/app/api/v1/api.py` | Mounted `schedules_router` under `/api/v1`. |
| `apps/backend/tests/test_schedules_v2_5_1.py` | Added 5 focused test functions covering Alembic upgrade/downgrade, model persistence & idempotency constraint, recurrence & invalid inputs, DST transitions, and authenticated API CRUD/isolation/lifecycle/active-run guards. |

---

## 2. Migration & API Behavior

- **Migration `0006`:** Verified `upgrade()` to `head`, `downgrade()` back to `0005_baseline_61_table_schema`, and re-`upgrade()` to `0006` on an isolated temporary SQLite database.
- **API Behavior:**
  - `POST /api/v1/schedules` derives `owner_user_id` exclusively from JWT `claims["user_id"]`, rejects extra fields (such as `owner_user_id`) with `422`, validates recurrence/timezone (`400` on error), and computes `nextRunAtUtc`.
  - `GET /api/v1/schedules`, `GET /{id}`, `PATCH /{id}`, `POST /{id}/pause|resume|cancel`, and `GET /{id}/runs` enforce ownership (`403` for other users, `401` when unauthenticated).
  - `PATCH /{id}` rejects edits with `409 Conflict` when `active_run_id` is non-null or when the schedule is in a terminal state (`COMPLETED` / `CANCELLED`).

---

## 3. Focused Verification Results

**Command executed:**
```powershell
cd C:\Projects\Nova-AI\apps\backend; C:\Projects\Nova-AI\apps\backend\.venv\Scripts\python.exe -m pytest tests/test_schedules_v2_5_1.py -v --tb=short
```
**Result:** `5 passed, 2 warnings in 17.05s` (exit code `0`):
- `test_1_migration_0006_upgrade_and_downgrade` — **PASSED**
- `test_2_model_persistence_and_idempotency_constraint` — **PASSED**
- `test_3_recurrence_calculations_and_invalid_inputs` — **PASSED**
- `test_4_dst_transitions_america_new_york` — **PASSED**
- `test_5_api_crud_isolation_lifecycle_and_active_run_guard` — **PASSED**

---

## 4. Remaining Limitations

- Scheduler polling loop and durable run claiming/dispatch (`V2.5.2`) are intentionally not implemented yet.
- Integration with `AgentExecutionEngine` / `BrowserWorkflowExecutor` (`V2.5.3`), user-scoped WebSocket notifications (`V2.5.4`), and Mission Control `SchedulePanel` UI remain for subsequent V2.5 milestones.
- The live application database (`data/nova_ai.db`) was not modified; migration `0006` was verified on an isolated temporary SQLite database.
