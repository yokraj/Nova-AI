# Nova AI — Swarm E2E Failure Root-Cause Audit

**Date:** 2026-12-27  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only (0 files modified, moved, or deleted)  
**FINAL VERDICT:** **ROOT CAUSE CONFIRMED**

---

## 1. Exact Failure Location & Execution Trace

1. **Test Entry Point:** `apps/frontend/scripts/runSwarmTests.ts` (line `90`) starts `NativeBridgeServer` on `127.0.0.1:3001` and calls `orchestrator.executeSwarmGoal('Analyze project security, write README, and verify deployment')` without acquiring or passing a Native Bridge session token.
2. **Swarm Orchestrator:** `apps/frontend/src/features/swarm/runtime/swarmOrchestrator.ts` dispatches the two initial parallel tasks (`Analyze Goal & Environment` → `system.get_info`; `Run Security & Policy Audit` → `system.process_list`) through `this.toolExecutor.executeTool(...)`.
3. **Tool Router:** `apps/frontend/src/features/ai-runtime/tool-router/toolExecutor.ts` (lines `220–265`) maps `system.get_info` → `GET_SYSTEM_INFO` and `system.process_list` → `LIST_PROCESSES` and calls `this.sysAdapter.execute(req)`.
4. **System Adapter (Root Cause):** `apps/frontend/src/features/execution-runtime/adapters/windowsSystemAdapter.ts` (lines `47–51`) constructs `NativeBridgeRequest` with a **hardcoded empty session token**:
   ```ts
   authorization: {
     userId: request.requestedBy || 'user',
     sessionToken: '',
     riskLevel: request.riskLevel,
   },
   ```
5. **Native Bridge Client Fail-Closed Rejection:** `apps/frontend/src/features/native-bridge/client/nativeBridgeClient.ts` (lines `35–47`) immediately rejects empty tokens **before any HTTP request is made**:
   - `status: 'DENIED'`
   - `errorReason: 'MISSING_BRIDGE_SESSION'`
   - `message: 'Native Bridge session token missing: unauthenticated client execution is denied.'`
6. **Retry Loop Exhaustion (~6 ms):** `SwarmOrchestrator` treats `toolRes.success === false` as recoverable (`RETRY_TASK` → `t.state = 'WAITING'`), immediately retries the same two tasks until `Execution budget limit reached` (`maxSteps: 30`), and exits with `0/5 tasks (0% readiness)`. Downstream filesystem tasks referencing `data/swarm_workspace/` are never reached.

---

## 2. Root Cause Summary

- **Primary Cause:** **Hardcoded empty `sessionToken: ''` in `WindowsSystemAdapter.execute()`** (`apps/frontend/src/features/execution-runtime/adapters/windowsSystemAdapter.ts:49`), combined with no session-token propagation path from `SwarmOrchestrator` / `ToolExecutor` / `runSwarmTests.ts`.
- **Secondary Cause (Orchestrator Retry Behavior):** `SwarmOrchestrator` retries `MISSING_BRIDGE_SESSION` (`DENIED`) responses as if they were transient failures until exhausting `ExecutionBudget` (`maxSteps: 30`), instead of failing fast on non-retryable auth/denial errors.
- **Unrelated to Step 3 Migration:** Neither `system.get_info` nor `system.process_list` accesses `.nova_swarm_workspace` or `data/swarm_workspace/`.

---

## 3. Production vs Test Context Impact

- **Affects Production Paths:** **Yes.** Any caller invoking `system.*` tools through `ToolExecutor` → `WindowsSystemAdapter.execute()` hits the same hardcoded `sessionToken: ''` and is immediately denied by `NativeBridgeClient.executeNative()`.
- **Security Assessment:** `NativeBridgeClient`'s fail-closed check is **working as intended** and must **not** be weakened or bypassed.

---

## 4. Recommended Minimal Fix (Not Implemented)

1. Pass a valid authenticated Native Bridge session token through `ExecutionRequest` (or a dedicated session provider injected into `WindowsSystemAdapter`) rather than hardcoding `sessionToken: ''`.
2. In `runSwarmTests.ts`, acquire a legitimate test session token from the started `NativeBridgeServer` instance and pass it to `SwarmOrchestrator`.
3. In `SwarmOrchestrator`, treat `DENIED` / `MISSING_BRIDGE_SESSION` errors as non-retryable so they fail fast instead of burning all 30 budget steps.

### Files Requiring Modification
- `apps/frontend/src/features/execution-runtime/adapters/windowsSystemAdapter.ts`
- `apps/frontend/src/features/ai-runtime/tool-router/toolExecutor.ts` (propagate session token from execution context)
- `apps/frontend/src/features/swarm/runtime/swarmOrchestrator.ts` (propagate token + stop retrying `DENIED`)
- `apps/frontend/scripts/runSwarmTests.ts` (obtain and pass valid test session token)

### Verification Plan
1. Re-run `node ./node_modules/tsx/dist/cli.mjs scripts/runSwarmTests.ts` and confirm `9/9` pass (including `data/swarm_workspace/` creation, write, and read).
2. Run `tsc --noEmit` in `apps/frontend`.
3. Confirm unauthenticated calls to `NativeBridgeClient.executeNative()` with no token remain **denied** (`MISSING_BRIDGE_SESSION`).
