# Nova Browser Automation V2.1 — Application Integration Readiness Audit

**Audit Date:** 2026-12-22  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only Audit

---

## 1. Existing Reusable Architecture

1. **Browser Workflow Engine (V2):**
   - [browser_workflow.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/automation/browser_workflow.py): `BrowserWorkflowExecutor` (`create_workflow`, `start`, `pause`, `resume`, `cancel`, `load_workflow`), `BrowserWorkflowExecution`, `BrowserWorkflowStep`, `BrowserWorkflowState`.
   - Enforces `owner_user_id` ownership (`_assert_owner`), `ServerApprovalManager` single-use tokens (`AWAITING_APPROVAL` + `pending_action_preview`), `detect_auth_or_challenge()` (`AWAITING_AUTH`), `DurableCheckpointStore` disk persistence (`data/checkpoints/browser_v2` with `redact_secrets()`), and `sanitize_untrusted_web_payload()`.
2. **Backend Auth, RBAC & Approvals:**
   - [rbac.py](file:///C:/Projects/Nova-AI/apps/backend/app/identity/infrastructure/rbac.py): `PermissionChecker("platform:read")` / `PermissionChecker("platform:write")` returning JWT `claims` (`user_id`, `role`).
   - [missions_router.py](file:///C:/Projects/Nova-AI/apps/backend/app/api/v1/missions_router.py): `_assert_mission_owner_or_admin()` pattern + `MissionApprovalModel`.
   - [approvals_router.py](file:///C:/Projects/Nova-AI/apps/backend/app/api/v1/approvals_router.py) & [apps/backend/app/inference/api.py](file:///C:/Projects/Nova-AI/apps/backend/app/inference/api.py): Live `ServerApprovalManager` pending/approve/reject endpoints + `AuditEventModel` recording.
3. **WebSocket Gateway:**
   - [apps/backend/app/websocket/router.py](file:///C:/Projects/Nova-AI/apps/backend/app/websocket/router.py): `/ws/dashboard` with JWT handshake auth (`authenticate_websocket_connection`), RBAC permission check, and channel broadcasting.
4. **Frontend Approval UI:**
   - [SecurityApprovalBanner.tsx](file:///C:/Projects/Nova-AI/apps/frontend/src/features/dashboard/components/SecurityApprovalBanner.tsx): Polls `/api/v1/inference/approvals/pending` with `Bearer nova_auth_token`, posts `approve`/`reject`, and emits `nova:approval-token-issued` custom events.

---

## 2. Missing Integration Points

1. **No FastAPI Router for `BrowserWorkflowExecutor`:** Neither [apps/backend/app/automation/api.py](file:///C:/Projects/Nova-AI/apps/backend/app/automation/api.py) (DAG `WorkflowService`) nor `missions_router.py` exposes `BrowserWorkflowExecutor` (`start`, `list`, `get/restore`, `pause`, `resume`, `cancel`).
2. **Mission Control UI Uses Mock Data:** [MissionWorkspace.tsx](file:///C:/Projects/Nova-AI/apps/frontend/src/features/missions/components/MissionWorkspace.tsx#L16-L60) (rendered by `MissionControlPage`) uses `MOCK_MISSIONS` and `MockMissionEngine`, not live backend REST endpoints.
3. **No List-Checkpoints Method on `BrowserWorkflowExecutor`:** `BrowserWorkflowExecutor` currently loads by `workflow_id` (`load_workflow`), and needs a `list_workflows(user_id)` helper scanning memory + `DurableCheckpointStore` directory filtered strictly by `owner_user_id` for app-restart restoration.
4. **No Frontend Browser Workflow Panel / Control Wiring:** No UI panel currently displays `workflow_id`, `progress_percent`, completed/pending steps, `AWAITING_AUTH` prompts, `pending_action_preview`, or `recovery_explanation`.

---

## 3. Recommended Minimal API Contracts (FastAPI `/api/v1/browser-workflows`)

All endpoints MUST require `claims: dict = Depends(PermissionChecker("platform:read" | "platform:write"))` and derive `caller_user_id = str(claims["user_id"])` from the verified JWT (never from request body):

- `POST /api/v1/browser-workflows/start` (`platform:write`)
  - Body: `{ "goal": str }`
  - Action: Calls `executor.start(goal=payload.goal, user_id=caller_user_id)`
  - Response: Serialized `BrowserWorkflowResponse` (`workflowId`, `goal`, `state`, `progressPercent`, `currentStepIndex`, `steps` [sanitized via `to_dict()`], `pendingApprovalId`, `pendingActionPreview`, `authPrompt`, `recoveryExplanation`, `extractedResults`).
- `GET /api/v1/browser-workflows` (`platform:read`)
  - Action: Lists workflows in memory + `DurableCheckpointStore` filtered to `owner_user_id == caller_user_id` (restores state after restart).
- `GET /api/v1/browser-workflows/{workflow_id}` (`platform:read`)
  - Action: Calls `executor.load_workflow(workflow_id, caller_user_id)` (403 on owner mismatch, 404 if missing).
- `POST /api/v1/browser-workflows/{workflow_id}/pause` (`platform:write`)
  - Action: Calls `executor.pause(workflow_id, caller_user_id)`.
- `POST /api/v1/browser-workflows/{workflow_id}/resume` (`platform:write`)
  - Body: `{ "approvalToken"?: str, "approvalTokens"?: Record<string, string> }`
  - Action: Calls `executor.resume(workflow_id, caller_user_id, approval_token=..., approval_tokens=...)` (validates against `ServerApprovalManager` with `caller_user_id`).
- `POST /api/v1/browser-workflows/{workflow_id}/cancel` (`platform:write`)
  - Action: Calls `executor.cancel(workflow_id, caller_user_id)`.

*(Optional live push)*: Broadcast sanitized workflow state summaries (`workflow_id`, `state`, `progress_percent`, `pending_approval_id`) on `/ws/dashboard` scoped to `user_id == caller_user_id` without exposing raw page text, secrets, or tokens.

---

## 4. Frontend Components to Reuse

- [SecurityApprovalBanner.tsx](file:///C:/Projects/Nova-AI/apps/frontend/src/features/dashboard/components/SecurityApprovalBanner.tsx): Already displays `ServerApprovalManager` pending approvals (`action_description` includes `[bwf_...:bstep_...] <preview>`) and posts `/inference/approvals/{id}/approve|reject`! Listening to `nova:approval-token-issued` (or approving directly and calling `POST /resume`) reuses the existing approval UI with zero duplicate approval flows.
- [MissionControlPage.tsx](file:///C:/Projects/Nova-AI/apps/frontend/src/pages/MissionControlPage.tsx) / [MissionWorkspace.tsx](file:///C:/Projects/Nova-AI/apps/frontend/src/features/missions/components/MissionWorkspace.tsx): Host a focused `BrowserWorkflowPanel` component inside Mission Control (or alongside it) showing goal input, workflow state badge (`RUNNING`, `PAUSED`, `AWAITING_AUTH`, `AWAITING_APPROVAL`, `COMPLETED`, `FAILED`, `CANCELLED`), step checklist, preview/auth banner, recovery message, and `Pause` / `Resume` / `Cancel` buttons.

---

## 5. Security Risks & Controls

1. **Cross-User Access:** Every endpoint must pass `caller_user_id` from JWT `claims` into `load_workflow` / `pause` / `resume` / `cancel`; `list_workflows` must strictly filter by `owner_user_id`.
2. **Approval Bypass Prevention:** Frontend `Approve` button only calls `ServerApprovalManager` (`/inference/approvals/{id}/approve` or `/approvals/{id}/decision`). Backend `BrowserWorkflowExecutor.resume()` re-verifies and consumes the single-use token inside `ServerApprovalManager` & `UnifiedToolRegistry`.
3. **Secret & Untrusted Data Hygiene:** Never return cookies, passwords, OTPs, or CDP WebSocket URLs in API responses; `to_dict()` / `DurableCheckpointStore` redact secrets and `sanitize_untrusted_web_payload()` keeps extracted page text wrapped as untrusted data.

---

## 6. Smallest Safe Implementation Sequence (V2.1)

1. **Backend `BrowserWorkflowExecutor.list_workflows(user_id)`:** Scan `data/checkpoints/browser_v2/*.json` + memory, filtering strictly by `owner_user_id`.
2. **Backend FastAPI Router (`apps/backend/app/api/v1/browser_workflows_router.py`):** Implement the 6 authenticated endpoints above + mount in `apps/backend/app/api/v1/api.py`.
3. **Backend Focused API Tests (`tests/test_browser_workflows_api.py`):** Verify auth (401 without JWT), cross-user 403 isolation, `start -> AWAITING_APPROVAL -> approve -> resume -> COMPLETED`, `AWAITING_AUTH` handling, `pause`/`cancel`, and restart restoration from disk checkpoint.
4. **Frontend API Client + `BrowserWorkflowPanel`:** Add typed API service (`browserWorkflowApi.ts`) + `BrowserWorkflowPanel.tsx` in Mission Control, reusing `SecurityApprovalBanner` for approvals, and verify `tsc -b` + `eslint` + `vite build`.
