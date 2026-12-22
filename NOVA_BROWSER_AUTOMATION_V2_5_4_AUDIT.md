# Nova Browser Automation V2.5.4 — Focused Read-Only Audit

**Date:** 2026-12-22  
**Repository:** `C:\Projects\Nova-AI`  
**Scope:** Phase 1 Read-Only Audit for Real-Time Schedule Notifications & Mission Control `SchedulePanel`.

---

## 1. Existing Reusable Infrastructure

| Component | File Path | Reusable Capability |
|---|---|---|
| **WebSocket Gateway & Manager** | `apps/backend/app/websocket/router.py`, `manager.py`, `subscriptions.py` | Authenticated `/ws/dashboard?token=...` endpoint; `manager.broadcast_to_user(user_id, message)` already filters active connections by `conn.user_id`; `notifications` / `workflows` / `dashboard` channels already in `SUPPORTED_CHANNELS`. |
| **Schedule Management API** | `apps/backend/app/api/v1/schedules_router.py` | Authenticated `/api/v1/schedules` CRUD, `/pause`, `/resume`, `/cancel`, `/runs` with JWT `user_id` ownership and `403` isolation. |
| **Durable Scheduler Engine** | `apps/backend/app/ai/automation/proactive_scheduler.py` | `ProactiveSchedulerService` with `dispatch_run()`, `resume_scheduled_run()`, `cancel_scheduled_run()`, `reconcile_active_runs()`, `recover_interrupted_runs()`. |
| **Mission Control & Approvals** | `apps/frontend/src/features/missions/components/MissionWorkspace.tsx`, `BrowserWorkflowPanel.tsx`, `SecurityApprovalBanner.tsx` | `MissionWorkspace.tsx` hosts panels; `SecurityApprovalBanner.tsx` already integrates `/inference/approvals/pending` and `/approve` / `/reject` with `onApprovalTokenIssued` / `nova:approval-token-issued`. |
| **Frontend Config** | `apps/frontend/src/config/app.config.ts`, `apps/frontend/src/hooks/useDashboardData.ts` | `APP_CONFIG.apiBaseUrl` and `APP_CONFIG.wsUrl` (`?token=...`) conventions. |

---

## 2. Identified Gaps

1. **No Schedule Event Publisher:** `schedules_router.py` and `ProactiveSchedulerService` do not yet publish user-scoped WebSocket events to `manager.broadcast_to_user(user_id, payload)` on schedule mutations (`created`/`updated`/`paused`/`resumed`/`cancelled`) or run lifecycle transitions (`run_started`, `approval_required`, `auth_required`, `workflow_paused`, `workflow_resumed`, `run_completed`, `run_failed`, `run_cancelled`).
2. **No Scheduled-Run Resume/Cancel HTTP Endpoints:** `ProactiveSchedulerService.resume_scheduled_run()` and `cancel_scheduled_run()` exist in Python (`proactive_scheduler.py`), but `schedules_router.py` does not yet expose `POST /api/v1/schedules/{schedule_id}/runs/{run_id}/resume` and `/cancel` (needed for explicit approval resume / auth continuation / run cancellation from the UI).
3. **No Mission Control `SchedulePanel` or `scheduleApi.ts`:** `MissionWorkspace.tsx` has `<BrowserWorkflowPanel />` but no schedule list, create/edit form, pause/resume/cancel controls, run history / upcoming runs view, or live WebSocket schedule listener with reconnect resynchronization.

---

## 3. Exact Files Requiring Changes in Phase 2

1. `apps/backend/app/ai/automation/schedule_notifications.py` (new small helper): Builds sanitized, secret-free event envelopes (`eventId`, `eventType`, `channel: "schedules"`, `scheduleId`, `runId`, `workflowId`, `agentPlanId`, `approvalId`, `status`, `timestamp`, `message`) and delivers strictly via `manager.broadcast_to_user(user_id, payload)`.
2. `apps/backend/app/ai/automation/proactive_scheduler.py`: Emit user-scoped lifecycle events on run start, `AWAITING_APPROVAL`, `AWAITING_AUTH`, `COMPLETED`, `FAILED`, `CANCELLED`, and resume/reconcile transitions.
3. `apps/backend/app/api/v1/schedules_router.py`: Emit user-scoped events on create/update/pause/resume/cancel, and expose `POST /{schedule_id}/runs/{run_id}/resume` and `POST /{schedule_id}/runs/{run_id}/cancel` delegating to `ProactiveSchedulerService` with JWT `user_id` ownership checks.
4. `apps/frontend/src/features/missions/api/scheduleApi.ts` (new): Typed REST client for `/api/v1/schedules` and `/runs/{runId}/resume|cancel`.
5. `apps/frontend/src/features/missions/components/SchedulePanel.tsx` (new): Mission Control schedule list, create/edit form, pause/resume/cancel (with confirmation), upcoming runs & run history, linked `agentPlanId`/`workflowId`, inline approval/auth UX integrated with `SecurityApprovalBanner`, and reconnect-resilient WebSocket listener.
6. `apps/frontend/src/features/missions/components/MissionWorkspace.tsx`: Mount `<SchedulePanel />`.
