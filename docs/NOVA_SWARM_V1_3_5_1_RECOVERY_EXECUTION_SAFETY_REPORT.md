# Nova Swarm V1.3.5.1 — Recovery Execution Safety Report

**Date:** 2026-12-29  
**Repository:** `C:\Projects\Nova-AI`  
**Final Verdict:** **PASS**

## 1. Initial Audit Findings
Auditing V1.3.5 identified four execution-boundary enforcement gaps:
1. `assessRunRecovery()` was purely advisory; `SwarmOrchestrator` did not enforce `SKIP_COMPLETED`, `BLOCKED`, `MANUAL_REVIEW_REQUIRED`, or `ELIGIBLE_READ_ONLY` before calling `ToolExecutor.executeTool()`.
2. `data/nova_ai.db` had no recovery claim lock table (`PRIMARY KEY (run_id, task_id)`) to prevent two simultaneous recovery requests from executing the same task concurrently.
3. Crash-after-side-effect before completion persistence had no persistent `CLAIMED` lock to block automatic replay.
4. `assessRunRecovery()` did not reject duplicate or prototype-polluting (`__proto__`) `taskId` entries in corrupted persisted records.

## 2. Exact Files Changed
- `apps/desktop/src/swarmHistoryStore.ts`
- `apps/frontend/src/features/swarm/runtime/swarmOrchestrator.ts`
- `apps/desktop/src/swarmHistoryStore.test.ts`

No authentication modules, auth gate, History UI layout, second database, or unrelated modules were modified.

## 3. Recovery Enforcement Architecture
1. **Execution-Boundary Gate (`swarmOrchestrator.ts`)**
   - Added `SwarmRecoveryDecision` and `SwarmRecoveryPolicy` (`decisions`, `acquireClaim`, `releaseClaim`) on `SwarmOrchestratorOptions`.
   - Enforced immediately before `ToolExecutor.executeTool()` inside `runSingleTask`:
     - **`SKIP_COMPLETED`:** Marks task completed without calling `ToolExecutor` or incrementing step budget (`replayed: false`).
     - **`BLOCKED`:** Fails closed immediately (`RECOVERY_BLOCKED`, emits `TASK_BLOCKED`), never reaches `ToolExecutor`.
     - **`MANUAL_REVIEW_REQUIRED`:** Forces fresh explicit user approval even for otherwise low-risk tools; without approval handler, halts safely (`RECOVERY_MANUAL_REVIEW_REQUIRED`), never accepts persisted state or old tokens as authorization.
     - **`ELIGIBLE_READ_ONLY`:** Re-verifies `getSwarmToolRiskLevel(t.toolName) === 'LOW'` (fails closed with `RECOVERY_NOT_READ_ONLY` if mismatched).
     - **Claim Lock Acquisition:** Calls `acquireClaim(taskId, decision)` before execution; if denied or if DB throws, fails closed (`RECOVERY_CLAIM_DENIED`) before `ToolExecutor`. Finalizes claim status in `finally`.
2. **SQLite Migration v2 & Atomic Claim Locks (`swarmHistoryStore.ts`)**
   - Upgraded `SWARM_SCHEMA_LATEST_VERSION` from `1` to `2` inside existing `data/nova_ai.db`.
   - Created `swarm_recovery_claims` with `PRIMARY KEY (run_id, task_id)` and `FOREIGN KEY(run_id) REFERENCES swarm_runs(run_id) ON DELETE CASCADE`.
   - Updated `rollbackMigration()` to support `v2 → v1 → v0`.
   - Added `claimTaskForRecovery()` (`BEGIN IMMEDIATE` transaction rejecting `SKIP_COMPLETED`, `BLOCKED`, existing claims, and DB failures), `finalizeTaskRecoveryClaim()` (enforces matching `claim_id`), and `getTaskRecoveryClaim()`.
   - Hardened `assessRunRecovery()` to fail closed (`CORRUPTED_OR_INCOMPLETE_RECORD`) on duplicate or dangerous (`__proto__`, `constructor`, `prototype`) `taskId` values.

## 4. Build & Automated Test Results
- **Desktop build & bundle:** PASS (`tsc -p tsconfig.json`, `bundle-swarm.cjs` → `dist/swarmRuntime.cjs`, `327.5kb`)
- **Frontend typecheck & build:** PASS (`tsc --noEmit`, `vite build` in `12.91s`)
- **Desktop & Swarm unit tests:** **42/42 PASS** (`shortcutManager.test.js`, `swarmRunner.test.js`, `backendAuthManager.test.js`, `swarmHistoryStore.test.js`, `691.86ms`)

New V1.3.5.1 test coverage (`swarmHistoryStore.test.ts`):
- Migration `v0 → v2`, rollback `v2 → v1 → v0`, re-apply `v0 → v2`, and `PRAGMA integrity_check === 'ok'`.
- `SKIP_COMPLETED` and `BLOCKED` rejected by `claimTaskForRecovery()`.
- Simultaneous/duplicate claim rejected (`RECOVERY_ALREADY_CLAIMED:CLAIMED`).
- Mismatched `claim_id` cannot finalize another caller's claim.
- Duplicate and `__proto__` `taskId` fail closed as `CORRUPTED_OR_INCOMPLETE_RECORD`.
- `SwarmOrchestrator` execution boundary: `SKIP_COMPLETED` skips `ToolExecutor`, `BLOCKED` never reaches `ToolExecutor`, `MANUAL_REVIEW_REQUIRED` halts without fresh approval even for low-risk tools, `ELIGIBLE_READ_ONLY` rejects `HIGH`-risk `filesystem.write_file`, valid `ELIGIBLE_READ_ONLY` executes, and throwing `acquireClaim` (`SQLITE_BUSY`) blocks execution before `ToolExecutor`.

## 5. Live Windows SQLite & NativeBridge Validation
Executed two simultaneous recovery runs (`Promise.all([callerA, callerB])`) against a cloned `data/nova_ai.db` and real `NativeBridgeServer` with all four task classes (`t-done`, `t-ro`, `t-se`, `t-blocked`), plus a simulated crash claim (`t-crash-se`):

```json
{
  "nativeBridgeCallsCount": 1,
  "nativeBridgeCalls": [
    "SYSTEM_CONTROL:GET_SYSTEM_INFO"
  ],
  "callerAStatus": "FAILED",
  "callerBStatus": "FAILED",
  "roClaimStatus": "COMPLETED",
  "crashFirstClaimOk": true,
  "crashReplayBlockedOk": true,
  "crashReplayError": "RECOVERY_ALREADY_CLAIMED:CLAIMED",
  "crashClaimStatus": "CLAIMED",
  "clonedDbIntegrity": { "ok": true, "result": "ok" },
  "realNovaDbIntegrity": { "ok": true, "result": "ok" },
  "realNovaDbSchemaVersion": 2
}
```

- Exactly **1** NativeBridge call executed across **2 simultaneous callers × 4 tasks = 8 attempted dispatches** (`t-ro` executed once; `t-done`, `t-se`, `t-blocked`, and the duplicate `t-ro` were all blocked at the boundary).
- Simulated crash claim (`t-crash-se`) stayed `CLAIMED` and blocked replay (`RECOVERY_ALREADY_CLAIMED:CLAIMED`).
- Both cloned DB and real `data/nova_ai.db` passed `PRAGMA integrity_check === 'ok'`; real DB schema is at version `2`.

## 6. Known Limitations
- Recovery execution does not claim OS-level exactly-once guarantees for external side effects; instead, uncertain side-effecting tasks fail closed as `MANUAL_REVIEW_REQUIRED` and require explicit fresh operator approval.
- A one-click **Recover** IPC trigger/button in Electron UI was intentionally omitted to keep V1.3.5.1 scoped to execution-boundary enforcement and atomic SQLite claim safety.

## 7. Final Verdict
**PASS** — Every recovery decision (`SKIP_COMPLETED`, `BLOCKED`, `MANUAL_REVIEW_REQUIRED`, `ELIGIBLE_READ_ONLY`) is now enforced immediately before `ToolExecutor.executeTool()`, backed by atomic SQLite v2 claim locks in `data/nova_ai.db`, verified by 42/42 automated tests, desktop/frontend builds, and live concurrent NativeBridge validation.
