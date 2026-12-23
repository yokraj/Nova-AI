# Nova V2.5.0 — Persistent Proactive Scheduler Readiness Audit

**Date:** 2026-12-22  
**Repository:** `C:\Projects\Nova-AI`  
**Audit Type:** Read-Only Architecture & Readiness Audit

---

## Final Verdict

**READY FOR V2.5 IMPLEMENTATION**

V2.4.2 resolved the shared `BrowserWorkflowExecutor.get_instance()` singleton split, `extracted_results` checkpoint restoration, and frontend `agentPlanId` contract. Nova's authentication (`PermissionChecker` + JWT `user_id`), approval (`ServerApprovalManager`), durable checkpointing (`DurableCheckpointStore`), database session/Alembic baseline (`0005`), and WebSocket connection tracking (`ConnectionManager`) are in place and ready to support a persistent, user-isolated V2.5 proactive scheduler without adding external dependencies.

---

## 1. Existing Infrastructure Inventory

| Component | File Path | Current Status | V2.5 Reusability |
|---|---|---|---|
| **Shared Browser Workflow Engine** | `apps/backend/app/ai/automation/browser_workflow.py` | **Implemented (V2.4.2)** — `BrowserWorkflowExecutor.get_instance()`, `_in_flight`, `_pause_requested`, `_cancel_requested`, `DurableCheckpointStore` persistence | **Reuse directly** for all browser workflow dispatches |
| **Agent Execution Engine** | `apps/backend/app/intelligence/agent_execution_engine.py` | **Implemented (V2.4.2)** — `TaskIntent.BROWSER_WORKFLOW`, `_execute_browser_workflow_plan()`, shared `BrowserWorkflowExecutor.get_instance()`, `agent_plan_id` lifecycle methods | **Reuse directly** for natural-language scheduled goals |
| **Server Approval Manager** | `apps/backend/app/security/approval_manager.py` | **Implemented** — `appr_*` single-use tokens, SHA-256 argument hash, owner binding, 300s TTL | **Reuse directly**; scheduled consequential actions must pause in `AWAITING_APPROVAL` |
| **Durable Checkpoint Store** | `apps/backend/app/ai/kernel/durable_checkpoint_store.py` | **Implemented** — atomic JSON persistence + `redact_secrets()` | **Reuse directly** for workflow/agent state |
| **Database & Alembic** | `apps/backend/app/database/session.py`, `apps/backend/alembic/versions/0001..0005` | **Implemented** — async SQLAlchemy (`SessionLocal`, `get_db`) + 5 migrations | **Extend** via Alembic `0006` for `scheduled_tasks` and `scheduled_task_runs` |
| **Auth & RBAC** | `apps/backend/app/identity/infrastructure/rbac.py`, `security.py` | **Implemented** — JWT `claims["user_id"]`, `PermissionChecker` | **Reuse directly** on all `/api/v1/schedules/*` routes |
| **FastAPI Lifespan & Kernel** | `apps/backend/app/main.py`, `apps/backend/app/runtime/kernel.py` | **Implemented** — `lifespan()` boots/shuts down `RuntimeKernel` (`ServiceRegistry` + `IKernelService`) | **Hook here** to start/stop the scheduler loop cleanly |
| **WebSocket Manager** | `apps/backend/app/websocket/manager.py` | **Implemented** — tracks `WebSocketConnection` with `connection.user_id` | **Extend** with user-scoped notification delivery |
| **Mission Control Frontend** | `apps/frontend/src/features/missions/components/MissionWorkspace.tsx`, `BrowserWorkflowPanel.tsx` | **Implemented** — renders `BrowserWorkflowPanel` & `SecurityApprovalBanner` | **Extend** with `SchedulePanel` |
| **Automation Scheduler** | `apps/backend/app/ai/automation/automation_scheduler.py` | **Timeout wrapper only** (22 lines, `anyio.fail_after`) | Not a persistent scheduler; keep as timeout utility |
| **UnifiedSchedulerRuntime** | `apps/backend/app/ai/os_runtime/scheduler_runtime.py` | **In-memory stub** (`self._jobs: List[SchedulerJob] = []`, no loop/DB) | Do not reuse as-is; replace/back with DB-backed V2.5 service |
| **AgentScheduler** | `apps/backend/app/agents/scheduler/scheduler.py` | **In-memory queue** (`Dict[UUID, AgentJob]`, no DB/cron/ownership) | Not suitable for persistent cross-restart schedules |
| **ProactiveRuntime** | `apps/backend/app/ai/os_runtime/proactive_runtime.py` | **Hardcoded mock** (returns static `rec_01`, `rec_02`) | Not usable without real DB-backed schedule/trigger engine |
| **NotificationManager** | `apps/backend/app/ai/assistant/notification_manager.py` | **Log-only stub** (21 lines, logs info and returns `True`) | Wire to DB + user-scoped WebSocket push in V2.5.4 |

**Missing Capabilities (to build in V2.5):**
- Persistent schedule definitions (`scheduled_tasks`) and durable run/claim history (`scheduled_task_runs`).
- Timezone-aware (`zoneinfo`) recurrence & next-run computation (one-time, daily, weekly, interval, 5-field cron) using Python stdlib (zero new dependencies).
- Atomic DB-level run claiming/locking, missed-run policy enforcement, overlap prevention, and restart recovery.
- User-scoped schedule REST API (`/api/v1/schedules/*`), proactive notifications, and Mission Control schedule UI.

---

## 2. Proposed Architecture

```mermaid
flowchart TD
    UI["Mission Control UI (SchedulePanel + SecurityApprovalBanner)"] -->|"JWT Auth REST /api/v1/schedules/*"| SR["Schedules Router"]
    SR -->|"CRUD / Pause / Resume / Cancel"| DB[("SQLite / SQLAlchemy: scheduled_tasks + scheduled_task_runs")]
    Lifespan["FastAPI lifespan() / RuntimeKernel"] -->|"start / shutdown"| Loop["ProactiveSchedulerService (asyncio poll loop)"]
    Loop -->|"1. Atomic claim due task + create run"| DB
    Loop -->|"2. Dispatch via AgentExecutionEngine"| AEE["AgentExecutionEngine (user_id bound)"]
    AEE -->|"3. TaskIntent.BROWSER_WORKFLOW"| BWE["Shared BrowserWorkflowExecutor.get_instance()"]
    BWE -->|"4. Consequential step"| SAM["ServerApprovalManager (AWAITING_APPROVAL)"]
    BWE -->|"5. Checkpoint"| DCS["DurableCheckpointStore"]
    Loop -->|"6. Update run + compute next_run_at"| DB
    Loop -->|"7. User-scoped push"| WS["ConnectionManager (user_id filtered WS)"]
    WS --> UI
```

---

## 3. Proposed Database Schema (Alembic `0006`)

### Table 1: `scheduled_tasks`
| Column | Type | Notes |
|---|---|---|
| `id` | `String(36)` PK | `sched_<uuid>` |
| `owner_user_id` | `String(128)` NOT NULL, indexed | Derived strictly from JWT `user_id` |
| `name` | `String(255)` NOT NULL | Human-readable schedule title |
| `goal` | `Text` NOT NULL | Natural-language goal dispatched to `AgentExecutionEngine` |
| `schedule_type` | `String(20)` NOT NULL | `ONCE`, `DAILY`, `WEEKLY`, `INTERVAL`, `CRON` |
| `schedule_expr` | `String(128)` NULL | e.g. `09:00`, `MON,WED@09:00`, `3600`, or 5-field cron |
| `timezone` | `String(64)` NOT NULL | IANA timezone (e.g. `Asia/Kolkata`, `UTC`) for DST-safe `zoneinfo` math |
| `status` | `String(24)` NOT NULL, indexed | `ACTIVE`, `PAUSED`, `COMPLETED`, `CANCELLED` |
| `missed_run_policy` | `String(24)` NOT NULL | `SKIP` (default), `RUN_ONCE_CATCHUP`, `FAIL` |
| `overlap_policy` | `String(24)` NOT NULL | `SKIP_IF_RUNNING` (default), `QUEUE`, `ALLOW` |
| `max_retries` | `Integer` NOT NULL default `0` | Retry budget for transient idempotent dispatch failures |
| `next_run_at_utc` | `DateTime(timezone=True)` NULL, indexed | Next scheduled fire time in UTC |
| `last_run_at_utc` | `DateTime(timezone=True)` NULL | Last fire timestamp |
| `active_run_id` | `String(36)` NULL | Non-null while a run is claimed/active/awaiting approval or auth |
| `created_at` / `updated_at` | `DateTime(timezone=True)` | Audit timestamps |

### Table 2: `scheduled_task_runs` (Durable Pending/Execution Queue)
| Column | Type | Notes |
|---|---|---|
| `id` | `String(36)` PK | `srun_<uuid>` |
| `schedule_id` | `String(36)` FK -> `scheduled_tasks.id` (CASCADE), indexed | Parent schedule |
| `owner_user_id` | `String(128)` NOT NULL, indexed | Denormalized for fast owner queries |
| `idempotency_key` | `String(128)` UNIQUE NOT NULL | `<schedule_id>:<scheduled_for_utc_iso>` — prevents duplicate dispatch |
| `scheduled_for_utc` | `DateTime(timezone=True)` NOT NULL | Nominal fire time |
| `status` | `String(24)` NOT NULL, indexed | `PENDING`, `CLAIMED`, `RUNNING`, `AWAITING_APPROVAL`, `AWAITING_AUTH`, `COMPLETED`, `FAILED`, `CANCELLED`, `SKIPPED` |
| `claimed_by` | `String(64)` NULL | Worker/process instance ID |
| `claimed_at_utc` | `DateTime(timezone=True)` NULL | Lease/claim timestamp |
| `agent_plan_id` | `String(64)` NULL | Linked `ExecutionPlan.plan_id` |
| `workflow_id` | `String(64)` NULL, indexed | Linked `BrowserWorkflowExecution.workflow_id` |
| `approval_id` | `String(64)` NULL | Linked `ServerApprovalManager` `appr_*` ID when paused |
| `attempt` | `Integer` NOT NULL default `0` | Current attempt count |
| `error_summary` | `Text` NULL | Redacted failure/recovery explanation |
| `started_at_utc` / `finished_at_utc` | `DateTime(timezone=True)` NULL | Execution timestamps |

---

## 4. State Transitions & Reliability Policies

- **Schedule Lifecycle:** `ACTIVE` ⇄ `PAUSED`; `ACTIVE`/`PAUSED` → `COMPLETED` (for `ONCE` after finish) or `CANCELLED`.
- **Run Lifecycle:** `PENDING` → `CLAIMED` → `RUNNING` → (`AWAITING_APPROVAL` | `AWAITING_AUTH` | `COMPLETED` | `FAILED` | `CANCELLED`).
- **Atomic Claiming & Duplicate Prevention:**
  - Claiming uses an atomic conditional `UPDATE scheduled_tasks SET active_run_id = :run_id WHERE id = :id AND status = 'ACTIVE' AND (active_run_id IS NULL OR :allow_overlap)` combined with `INSERT INTO scheduled_task_runs ...` protected by `UNIQUE(idempotency_key)`.
  - On backend restart, any `CLAIMED` or `RUNNING` runs without an active in-memory `_in_flight` workflow are reconciled against `BrowserWorkflowExecutor.get_instance().load_workflow(workflow_id, owner_user_id)` (which already normalizes interrupted `RUNNING` checkpoints to `PAUSED` without re-executing completed steps).
- **Timezone & DST Handling:**
  - Store `next_run_at_utc` in UTC; compute the next local occurrence using Python 3.14 stdlib `zoneinfo.ZoneInfo(schedule.timezone)` and convert back to UTC so DST spring-forward/fall-back shifts stay anchored to wall-clock time.
- **Missed-Run Policy (after downtime):**
  - Default `SKIP`: advance `next_run_at_utc` to the next future slot and record a `SKIPPED` run entry for auditability.
  - Optional `RUN_ONCE_CATCHUP`: coalesce all missed intervals into at most **one** `PENDING` run (never a storm of backlogged runs).
- **Approval & Security:**
  - Scheduled runs execute strictly as `owner_user_id` via `AgentExecutionEngine.execute_plan(..., user_id=owner_user_id)`.
  - Consequential actions never auto-approve: they pause in `AWAITING_APPROVAL`, persist `approval_id` on `scheduled_task_runs`, and notify the owner. Resuming requires explicit user approval via `ServerApprovalManager`.
  - No passwords, cookies, OTPs, or approval tokens are stored in `scheduled_tasks` or `scheduled_task_runs`.

---

## 5. Proposed API Design (`/api/v1/schedules`)

All endpoints require JWT authentication (`PermissionChecker("platform:read")` / `PermissionChecker("platform:write")`) and enforce `owner_user_id == claims["user_id"]` (`403 Forbidden` on cross-user access):
- `POST /api/v1/schedules` — Create schedule (validates timezone, recurrence, and `goal`)
- `GET /api/v1/schedules` — List caller's schedules
- `GET /api/v1/schedules/{schedule_id}` — Get schedule + recent runs
- `PATCH /api/v1/schedules/{schedule_id}` — Edit name, goal, recurrence, timezone, missed-run/overlap policy
- `POST /api/v1/schedules/{schedule_id}/pause` — Pause schedule
- `POST /api/v1/schedules/{schedule_id}/resume` — Resume schedule (recomputes `next_run_at_utc`)
- `POST /api/v1/schedules/{schedule_id}/cancel` — Cancel schedule (and active run if requested)
- `GET /api/v1/schedules/{schedule_id}/runs` — Execution history & linked `workflowId` / `approvalId`

**Notifications & Frontend:**
- Extend `ConnectionManager` (`apps/backend/app/websocket/manager.py`) with `send_to_user(user_id, event)` for `schedule.run_started`, `schedule.approval_required`, `schedule.auth_required`, `schedule.completed`, and `schedule.failed`.
- Add `SchedulePanel` inside `MissionWorkspace.tsx` reusing `SecurityApprovalBanner.tsx` and `BrowserWorkflowPanel.tsx` controls.

---

## 6. Recommended Implementation Phases

1. **V2.5.1 — Persistent Schedule Storage & Management:** Alembic `0006` (`scheduled_tasks`, `scheduled_task_runs`), SQLAlchemy models, `zoneinfo`-based recurrence calculator (stdlib), and authenticated `/api/v1/schedules` CRUD/pause/resume/cancel endpoints.
2. **V2.5.2 — Scheduler Engine & Durable Dispatch:** `ProactiveSchedulerService` wired into `main.py` `lifespan()` / `RuntimeKernel`, atomic claiming, `idempotency_key` deduplication, missed-run & overlap policies.
3. **V2.5.3 — Browser & Agent Execution Integration:** Dispatch claimed runs into `AgentExecutionEngine` + shared `BrowserWorkflowExecutor.get_instance()`, syncing `workflow_id`, `agent_plan_id`, `AWAITING_APPROVAL`, `AWAITING_AUTH`, `COMPLETED`, and `FAILED` states back to `scheduled_task_runs`.
4. **V2.5.4 — Approvals, Notifications & Mission Control UI:** User-scoped WebSocket notifications (`ConnectionManager.send_to_user`), `NotificationManager` integration, and `SchedulePanel` in `MissionWorkspace.tsx`.
5. **V2.5.5 — Recovery, Reliability & Focused Integration Testing:** Restart recovery tests (mid-run, `AWAITING_APPROVAL`, `AWAITING_AUTH`, missed-run coalescing, DST boundary tests, cross-user isolation, and duplicate-claim prevention).

---

## 7. Risks & Unresolved Questions

- **SQLite Write Contention:** Under SQLite (`nova_ai.db`), concurrent scheduler writes and API writes should use short transactions and WAL mode to avoid `database is locked` errors.
- **Single-User vs Multi-Worker Locking:** `idempotency_key` + conditional `UPDATE` prevents duplicate dispatch in single-process deployments; if multi-process Uvicorn workers are used later, scheduler polling should be pinned to one designated leader or guarded by a DB lease.
- **Idle Hardware / Local LLM Budget:** On RTX 3050 6GB / 12GB RAM, scheduled `AgentExecutionEngine` runs should respect `overlap_policy="SKIP_IF_RUNNING"` by default so background schedules do not starve interactive inference.
