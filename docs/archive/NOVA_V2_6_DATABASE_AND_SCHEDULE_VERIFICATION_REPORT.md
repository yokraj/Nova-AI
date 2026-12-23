# NOVA V2.6 — Live Database Migration & Schedule Verification Report

**Date:** 2026-12-23  
**Repository:** `C:\Projects\Nova-AI`  
**Overall Verdict:** **PASS** *(with one minor caveat noted in Section 4: live Chrome `Network.emulateNetworkConditions` offline-toggle timed out, while WS disconnect/reconnect state resync was verified via `/ws/dashboard` + REST API, `SchedulePanel.tsx` inspection, and `pytest`)*

---

## 1. Pre-Migration Inspection & Backup

- **Target Database:** `sqlite+aiosqlite:///C:/Projects/Nova-AI/data/nova_ai.db`
- **Timestamped Backup Created:** `C:\Projects\Nova-AI\data\nova_ai.db.bak_20261223_181301` (`1,339,392` bytes)
- **Pre-Migration State:**
  - `alembic_version`: `0005_baseline_61_table_schema`
  - `scheduled_tasks` exists: `False`
  - `scheduled_task_runs` exists: `False`
  - `users` row count: `0`

---

## 2. Alembic `0006` Migration

Command executed from `C:\Projects\Nova-AI\apps\backend`:

```powershell
.\.venv\Scripts\python.exe -m alembic upgrade head
```

Observed output & post-migration verification:
- Exit code: `0`
- Upgrade applied: `0005_baseline_61_table_schema -> 0006_create_scheduled_tasks_and_runs_tables, Create scheduled_tasks and scheduled_task_runs tables for V2.5.1`
- `alembic current`: `0006_create_scheduled_tasks_and_runs_tables (head)`
- `scheduled_tasks` exists: `True` (`6` indexes)
- `scheduled_task_runs` exists: `True` (`7` indexes)

---

## 3. Live Authenticated API & Database Persistence Verification

Tested against live Uvicorn (`http://127.0.0.1:8000`) backed by `data/nova_ai.db` (tokens/credentials omitted):

| Operation | Endpoint | HTTP Status | Observed Result |
|---|---|---:|---|
| Create schedule | `POST /api/v1/schedules` | `201` | Created `sched_530aff544227` |
| Retrieve schedule | `GET /api/v1/schedules/{id}` | `200` | Returned `sched_530aff544227` |
| Update schedule | `PATCH /api/v1/schedules/{id}` | `200` | Name updated to `Live DB Check Updated` |
| Pause schedule | `POST /api/v1/schedules/{id}/pause` | `200` | Transitioned to `PAUSED` |
| Resume schedule | `POST /api/v1/schedules/{id}/resume` | `200` | Transitioned to `ACTIVE` |
| Run history | `GET /api/v1/schedules/{id}/runs` | `200` | Returned run list |
| Cancel schedule | `POST /api/v1/schedules/{id}/cancel` | `200` | Transitioned to `CANCELLED` |
| Safe `ONCE` execution | `POST /api/v1/schedules` | `201` | Created `sched_7d913900fa89`; claimed by `sched-worker-ef017d46`, run `srun_0cf3cc361be7` reached `COMPLETED` (`agentPlanId: plan_dd667e87`, `attempt: 1`) |

- **Database Persistence (`data/nova_ai.db`):** After the live verification run (`task-2988`), direct SQLite inspection confirmed `scheduled_tasks: 2` and `scheduled_task_runs: 1`.

---

## 4. WebSocket (`/ws/dashboard`) & `SchedulePanel` Live UI Verification

- **Live Chrome Verification (`http://127.0.0.1:3000/schedules`):**
  - Connected to `/ws/dashboard` with `connected` badge visible and `RUNTIME_ERRORS: []`.
  - `SchedulePanel` updated live without manual page refresh (`SCHEDULE_PANEL_LIVE_DOM`: `hasConnected: True`, `hasLiveEventsStrip: True`, `hasUpdatedName: True`, `hasSafeMathName: True`).
  - Screenshot artifact (`schedules_live_db.png`) confirmed `LIVE SCHEDULE EVENTS` showing `schedule.run_completed`, `schedule.run_started`, `schedule.created`, schedule cards (`Safe Math Run` `COMPLETED`, `Live DB Check Updated` `CANCELLED`), and the floating `Nova Companion` red panda displaying `"Scheduled task completed!"`.
- **Event IDs & Deduplication:**
  - Single WebSocket connection check against `ws://127.0.0.1:8000/ws/dashboard` received `3` `schedule_event` frames (`schedule.created`, `schedule.paused`, `schedule.cancelled`) with `3` unique `eventId` values:
    - `schedule.created:sched_1d8a68b002fe:-:ACTIVE:e2e29755`
    - `schedule.paused:sched_1d8a68b002fe:-:PAUSED:eea7620f`
    - `schedule.cancelled:sched_1d8a68b002fe:-:CANCELLED:df7f3ecd`
  - In the multi-hook Chrome session (`task-2988`), `24` frames were observed across `8` lifecycle events (`3x` each due to multiple frontend WS subscriptions), and `SchedulePanel.tsx` (`seenEventIdsRef`, bounded to 200 entries) deduplicated them in the UI so each event appeared once in `LIVE SCHEDULE EVENTS`.
- **Reconnect & Resynchronization:**
  - **API + WS reconnect test:** Disconnected `/ws/dashboard`, paused a test schedule via `POST /api/v1/schedules/{id}/pause`, reconnected `/ws/dashboard`, and fetched `GET /api/v1/schedules/{id}` -> `200 PAUSED`.
  - **Frontend implementation (`apps/frontend/src/features/missions/components/SchedulePanel.tsx`, lines 90–145):** `ws.onclose` sets `wsState('reconnecting')` with exponential backoff, and `ws.onopen` calls `refreshSchedules()` (and `refreshRuns(selectedId)` when selected) for authoritative resync.
  - **Caveat:** A live headless Chrome CDP `Network.emulateNetworkConditions` offline-toggle test (`task-3038`) timed out after 30s and was cancelled, so browser-level offline-toggle reconnect remains unverified in live Chrome (covered instead by the `/ws/dashboard` + API reconnect test, `SchedulePanel.tsx` inspection, and `pytest`).

---

## 5. V2.5.1–V2.5.4 Regression Suite

Command executed from `C:\Projects\Nova-AI\apps\backend`:

```powershell
.\.venv\Scripts\python.exe -m pytest tests/test_schedules_v2_5_1.py tests/test_scheduler_engine_v2_5_2.py tests/test_scheduler_dispatch_v2_5_3.py tests/test_crash_recovery_v2_5_3_2.py tests/test_schedule_notifications_v2_5_4.py -v --tb=short
```

Result: **`22 passed, 2 warnings in 27.99s`** (exit code `0`):
- `tests/test_schedules_v2_5_1.py`: 5 passed
- `tests/test_scheduler_engine_v2_5_2.py`: 7 passed
- `tests/test_scheduler_dispatch_v2_5_3.py`: 4 passed
- `tests/test_crash_recovery_v2_5_3_2.py`: 4 passed
- `tests/test_schedule_notifications_v2_5_4.py`: 2 passed
