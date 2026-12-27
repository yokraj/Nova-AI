# Nova AI — Approval Token Propagation Audit

**Date:** 2026-12-27  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only (0 files modified, moved, or deleted)  
**FINAL VERDICT:** **IMPLEMENTATION READY**

---

## 1. Exact Approval Lifecycle (`NativeBridgeServer`)

Inspected `apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts` (lines `525–580`):
1. `verifyApprovalToken(request)` reads `request.authorization?.approvalToken`. If missing/empty, it returns `{ valid: false, errorReason: 'MISSING_APPROVAL_TOKEN', reason: 'OS action <cap>:<action> denied: explicit ServerApprovalManager approvalToken is required.' }`.
2. It requires a non-empty `request.authorization?.userId` (`MISSING_OWNER_IDENTITY` if absent).
3. It computes `expectedArgsHash = computeNativeBridgeArgsHash(capability, action, target, parameters)` (canonical SHA-256 binding).
4. Token types supported:
   - **Signed `nbappr_v1.*` tokens** verified via `verifySignedApprovalToken(...)` with atomic single-use consumption (`consumedApprovalJtis.set(jti, expMs)`).
   - **Opaque `ServerApprovalManager` `appr_*` tokens** verified & consumed atomically via `this.approvalVerifier` (fail closed).

---

## 2. Root Cause of `MISSING_APPROVAL_TOKEN`

- After the session-token fix, `system.get_info` (`GET_SYSTEM_INFO`) and `system.process_list` (`LIST_PROCESSES`) pass session auth and reach `NativeBridgeServer.verifyApprovalToken()`.
- Neither `ExecutionRequest`, `ToolExecutor`, `WindowsSystemAdapter`, nor `SwarmOrchestrator` propagates an `approvalToken` into `NativeBridgeRequest.authorization.approvalToken`.
- In addition, `SwarmOrchestrator`'s `isNonRetryableAuthError` regex does not yet match `MISSING_APPROVAL_TOKEN` (so it still retries missing-approval failures until `maxSteps: 30`).

---

## 3. Do `GET_SYSTEM_INFO` / `LIST_PROCESSES` Require Approval?

- **Current Server Policy:** Yes — `NativeBridgeServer` enforces `verifyApprovalToken()` uniformly on OS actions routed through `native-execute` (returning `MISSING_APPROVAL_TOKEN` for `SYSTEM_CONTROL:GET_SYSTEM_INFO` and `SYSTEM_CONTROL:LIST_PROCESSES`).
- **Recommendation:** Do **not** weaken `NativeBridgeServer` enforcement. Instead, propagate legitimate single-use approval tokens through `ExecutionRequest` → `WindowsSystemAdapter` → `NativeBridgeRequest`, and let `SwarmOrchestrator` fail fast on `MISSING_APPROVAL_TOKEN`.

---

## 4. Minimal Implementation Plan (Not Executed)

1. Add optional transient `approvalToken?: string` to `ExecutionRequest` (`executionRequest.ts`).
2. Forward `approvalToken` in `WindowsSystemAdapter.execute()` (`windowsSystemAdapter.ts`) when provided (leaving empty/undefined to fail closed).
3. In `SwarmOrchestrator` (`swarmOrchestrator.ts`), add `MISSING_APPROVAL_TOKEN` (and `APPROVAL_ARGS_MISMATCH` / `MISSING_OWNER_IDENTITY`) to `isNonRetryableAuthError` so missing approvals fail fast without exhausting `ExecutionBudget`.
4. In `apps/frontend/scripts/runSwarmTests.ts`, supply a legitimate `approvalTokenProvider` (issuing single-use `nbappr_v1.*` or test-verifier `appr_*` tokens bound to each task's canonical `capability`, `action`, `target`, and `parameters`).

---

## 5. Security Implications & Test Strategy

- Preserves full single-use, owner-bound, SHA-256 argument-bound approval enforcement.
- Zero hardcoded tokens, zero approval bypasses, and fail-fast handling when approval is absent.
- Test strategy: verify `runSwarmTests.ts` passes `9/9` with legitimate per-task approvals, and confirm unapproved calls fail fast with `MISSING_APPROVAL_TOKEN`.
