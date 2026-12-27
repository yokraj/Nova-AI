# Nova AI — Swarm Authentication Propagation Fix Report

**Date:** 2026-12-27  
**Repository:** `C:\Projects\Nova-AI`  
**Audit Basis:** `NOVA_SWARM_E2E_ROOT_CAUSE_AUDIT.md`, `NOVA_NATIVE_BRIDGE_SESSION_DESIGN_AUDIT.md`  
**FINAL VERDICT:** **PARTIAL** *(Native Bridge session-token propagation and fail-closed unauthenticated non-retry behavior are fixed and verified; `Real End-to-End Swarm Execution` now passes session authentication and reaches `NativeBridgeServer`, where it is intentionally blocked by the next security gate: `MISSING_APPROVAL_TOKEN` from `ServerApprovalManager`, which was NOT bypassed)*

---

## 1. Files Changed (Strictly the 5 Approved Files)

1. `apps/frontend/src/features/execution-runtime/types/executionRequest.ts`
   - Added optional transient `sessionToken?: string` field.
2. `apps/frontend/src/features/execution-runtime/adapters/windowsSystemAdapter.ts`
   - Replaced hardcoded `sessionToken: ''` with `(request.sessionToken || '').trim()` (preserving `NativeBridgeClient` fail-closed rejection when empty).
3. `apps/frontend/src/features/ai-runtime/tool-router/toolExecutor.ts`
   - Added optional `sessionTokenProvider?: () => string | undefined` constructor parameter and injected `sessionToken: this.getSessionToken()` into `system.*` `ExecutionRequest`.
4. `apps/frontend/src/features/swarm/runtime/swarmOrchestrator.ts`
   - Added optional `sessionTokenProvider` constructor parameter forwarded to `ToolExecutor`.
   - Added fail-fast non-retry handling for `MISSING_BRIDGE_SESSION|DENIED|UNAUTHORIZED|FORBIDDEN|APPROVAL_REQUIRED`.
5. `apps/frontend/scripts/runSwarmTests.ts`
   - Updated `new SwarmOrchestrator(() => server.getSessionSecret())` after `server.start(3001)`.

---

## 2. Verification Results

| Check | Result |
|---|---|
| Frontend TypeScript (`tsc --noEmit`) | **PASS** (`TSC_EXIT:0`) |
| Unauthenticated `SwarmOrchestrator()` execution | **PASS** — failed fast immediately with `MISSING_BRIDGE_SESSION` (zero retry loop) |
| Authenticated `ToolExecutor(() => s.getSessionSecret())` → `system.get_info` | **PASS (Auth Layer)** — reached `NativeBridgeServer` (`48 ms`), passed session auth, returned `errorReason: "MISSING_APPROVAL_TOKEN"` (`ServerApprovalManager` enforcement intact) |
| `scripts/runSwarmTests.ts` | **8/9 PASS** — E2E now fails at `MISSING_APPROVAL_TOKEN` rather than `MISSING_BRIDGE_SESSION` |

---

## 3. Remaining Hardcoded `sessionToken: ''` Assignments (Out of Scope for This Fix)

`rg -n "sessionToken: ''" apps/frontend/src` found `18` remaining occurrences in other adapters/tests not in the approved 5 files:
- `windowsApplicationAdapter.ts:56`
- `stepIdempotencyEngine.ts:36,64,94`
- `cdpClient.ts:17,44,76,103,149,178,207`
- `windowsWindowAdapter.ts:30`, `windowsScreenAdapter.ts:15`, `windowsMouseAdapter.ts:33`, `windowsKeyboardAdapter.ts:32,60`
- `screenProvider.ts:13`, `localVisionProvider.ts:157`

---

## 4. Remaining Limitations / Next Step

- **Approval-Token Propagation:** `NativeBridgeServer` requires an explicit `ServerApprovalManager` `approvalToken` even for `GET_SYSTEM_INFO` / `LIST_PROCESSES`. Supporting approved E2E execution requires supplying a real `ServerApprovalManager`-issued approval token (without bypassing approval checks).
- **Non-Retry Regex:** Adding `MISSING_APPROVAL_TOKEN` to `isNonRetryableAuthError` in `swarmOrchestrator.ts` will stop retries on missing approval tokens too.
