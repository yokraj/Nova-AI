# Nova Browser Automation V2.1 — Backend API & Mission Control Implementation Report

**Date:** 2026-12-22  
**Repository:** `C:\Projects\Nova-AI`

---

## 1. Exact Files Modified / Added

- [apps/backend/app/ai/automation/browser_workflow.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/automation/browser_workflow.py) — Added `list_workflows(user_id)` scanning memory and `DurableCheckpointStore` (`bwf_*.json`), normalized interrupted `RUNNING` checkpoints to `PAUSED` on restart restoration to prevent duplicate execution, and enforced `owner_user_id` filtering.
- [apps/backend/app/api/v1/browser_workflows_router.py](file:///C:/Projects/Nova-AI/apps/backend/app/api/v1/browser_workflows_router.py) — Added authenticated FastAPI router `/api/v1/browser-workflows` (`POST /start`, `GET /`, `GET /{workflow_id}`, `POST /{workflow_id}/pause`, `POST /{workflow_id}/resume`, `POST /{workflow_id}/cancel`).
- [apps/backend/app/api/v1/api.py](file:///C:/Projects/Nova-AI/apps/backend/app/api/v1/api.py) — Mounted `browser_workflows_router` under `/api/v1`.
- [apps/frontend/src/features/missions/api/browserWorkflowApi.ts](file:///C:/Projects/Nova-AI/apps/frontend/src/features/missions/api/browserWorkflowApi.ts) — Added typed REST client attaching `Authorization: Bearer <nova_auth_token>`.
- [apps/frontend/src/features/missions/components/BrowserWorkflowPanel.tsx](file:///C:/Projects/Nova-AI/apps/frontend/src/features/missions/components/BrowserWorkflowPanel.tsx) — Added Mission Control panel displaying workflow ID/goal, state, progress %, completed/pending steps, current action, `AWAITING_APPROVAL` preview + `SecurityApprovalBanner` integration, `AWAITING_AUTH` prompt, failure/recovery message, `Start` / `Pause` / `Resume` / `Cancel` / `Refresh` controls, and authenticated polling for active workflows.
- [apps/frontend/src/features/missions/components/MissionWorkspace.tsx](file:///C:/Projects/Nova-AI/apps/frontend/src/features/missions/components/MissionWorkspace.tsx) — Embedded `BrowserWorkflowPanel` into Mission Control.
- [apps/backend/tests/test_browser_workflows_api.py](file:///C:/Projects/Nova-AI/apps/backend/tests/test_browser_workflows_api.py) — Added focused FastAPI + live Chrome CDP integration tests.

---

## 2. API Contracts (`/api/v1/browser-workflows`)

All routes enforce `PermissionChecker("platform:read" | "platform:write")` and derive `user_id` strictly from validated JWT claims (`claims["user_id"]`):
- `POST /api/v1/browser-workflows/start` -> `201 Created`, body `{ "goal": string }`
- `GET /api/v1/browser-workflows/` -> `200 OK`, returns user-owned workflows (including restored checkpoints)
- `GET /api/v1/browser-workflows/{workflow_id}` -> `200 OK` / `403` / `404`
- `POST /api/v1/browser-workflows/{workflow_id}/pause` -> `200 OK` / `403` / `404`
- `POST /api/v1/browser-workflows/{workflow_id}/resume` -> `200 OK` / `403` / `404`, body `{ "approvalToken"?: string, "approvalTokens"?: Record<string, string> }`
- `POST /api/v1/browser-workflows/{workflow_id}/cancel` -> `200 OK` / `403` / `404`

**Live Updates Design Choice:** `/ws/dashboard` (`app/websocket/broadcaster.py:86`) broadcasts `"workflows"` events globally rather than per-user. To prevent cross-user workflow state leakage, `BrowserWorkflowPanel` uses authenticated polling (`GET /api/v1/browser-workflows/`) plus immediate updates on user actions and `nova:approval-token-issued` events.

---

## 3. Authentication, Ownership & Approval Verification

- **Unauthenticated access:** Rejected (`401`/`403`) on `POST /start`.
- **JWT-derived ownership:** Spoofing `"owner_user_id": "user-bob"` in `POST /start` is ignored; ownership is bound to JWT `user-alice`.
- **Cross-user isolation:** `GET /{id}`, `POST /pause`, `POST /resume`, and `POST /cancel` return `403 Forbidden` for `user-bob`, and `GET /` excludes `user-alice`'s workflows.
- **Restart restoration:** Clearing `executor._workflows` and calling `GET /` restored `bwf_*` state from `DurableCheckpointStore` disk JSON without re-executing steps.
- **Approval integration:** `AWAITING_APPROVAL` records appear in `GET /api/v1/inference/approvals/pending`, approve cleanly via `POST /api/v1/inference/approvals/{id}/approve`, and single-use `approval_token` resumes the workflow to `COMPLETED`.

---

## 4. Verification Results

1. **Backend Focused API & Live Chrome CDP Tests:**
   ```powershell
   cd C:\Projects\Nova-AI\apps\backend; C:\Projects\Nova-AI\apps\backend\.venv\Scripts\python.exe -m pytest tests/test_browser_workflows_api.py -v --tb=short
   ```
   **Result:** **2 passed in 11.61s** (`test_1_to_6_authenticated_api_ownership_checkpoints_and_approval_lifecycle`, `test_8_live_chrome_workflow_through_fastapi_endpoints`).
2. **Frontend TypeScript, ESLint & Build:**
   ```powershell
   cd C:\Projects\Nova-AI\apps\frontend; pnpm exec tsc -b; pnpm lint -- --quiet; pnpm build
   ```
   **Result:** `tsc -b` exit **0**, `eslint . --quiet` exit **0**, `vite build` exit **0** (2976 modules).

---

## 5. Implemented vs. Tested vs. Unverified & Known Limitations

- **Verified at Runtime:** Backend `BrowserWorkflowExecutor.list_workflows()`, all 6 `/api/v1/browser-workflows/*` FastAPI endpoints, JWT ownership & 403 cross-user rejection, checkpoint restoration, `/api/v1/inference/approvals/*` lifecycle, and live headless Chrome CDP execution through FastAPI endpoints.
- **Build/Lint Verified Only:** `browserWorkflowApi.ts`, `BrowserWorkflowPanel.tsx`, and `MissionWorkspace.tsx` pass `tsc -b`, `eslint`, and `vite build`.
- **Not Verified in Live Browser UI:** Interactive React UI rendering and button clicks in a running Vite + FastAPI browser session were not executed (the legacy `MOCK_MISSIONS` card grid in `MissionWorkspace.tsx` also remains alongside `BrowserWorkflowPanel`).
