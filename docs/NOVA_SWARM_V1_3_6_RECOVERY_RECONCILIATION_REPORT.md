# Nova Swarm V1.3.6 — Recovery Reconciliation & Claim Management Report

**Date:** 2026-12-29  
**Repository:** `C:\Projects\Nova-AI`  
**Final Verdict:** **PARTIAL** (all SQLite v3 migration/rollback, read-only claim inspection, stale detection, atomic manual reconciliation, optimistic concurrency, secret redaction, builds, 43/43 automated tests, and live cloned-DB reconciliation validation passed; authenticated interactive click-through of the Recovery Claims UI inside Electron was skipped because `#/agents` is protected by the permanent startup auth gate with no registered account)

## 1. Initial Audit Findings
After V1.3.5.1, `swarm_recovery_claims` (schema v2) stored active claim locks with `PRIMARY KEY (run_id, task_id)`, but lacked:
1. Read-only inspection with stale/unresolved flags and last-known task context (`listRecoveryClaims`).
2. Append-only audit table preserving reconciliation history (`swarm_reconciliation_events`).
3. Atomic manual reconciliation enforcing exact `claim_id`, optimistic concurrency (`expectedStatus`, `expectedUpdatedAt`), explicit confirmation, non-empty reason, and non-empty evidence reference.
4. Authorized Electron IPC handlers and compact UI controls inside the existing Swarm History panel.

## 2. Exact Files Changed
- `apps/desktop/src/swarmHistoryStore.ts`
- `apps/desktop/src/main.ts`
- `apps/desktop/src/preload.ts`
- `apps/frontend/src/features/companion/types/desktopBridge.ts`
- `apps/frontend/src/features/swarm/components/SwarmExecutionPanel.tsx`
- `apps/desktop/src/swarmHistoryStore.test.ts`

No authentication modules, auth gate, V1.3.5.1 execution-boundary enforcement, second database, or unrelated modules were modified.

## 3. Database Schema & Migration v3
Inside the existing **`data/nova_ai.db`**, bumped `SWARM_SCHEMA_LATEST_VERSION` from `2` to `3`:
- **`swarm_reconciliation_events`**:
  - `id INTEGER PRIMARY KEY AUTOINCREMENT`
  - `run_id TEXT NOT NULL`, `task_id TEXT NOT NULL`, `claim_id TEXT NOT NULL`
  - `previous_status TEXT NOT NULL`, `outcome TEXT NOT NULL`, `new_status TEXT NOT NULL`
  - `reason TEXT NOT NULL`, `evidence_ref TEXT NOT NULL`, `reconciled_at TEXT NOT NULL`
  - `FOREIGN KEY(run_id) REFERENCES swarm_runs(run_id) ON DELETE CASCADE`
  - Index: `idx_swarm_reconcil_run_task (run_id, task_id, id DESC)`
- Updated `rollbackMigration()` to support **`v3 → v2 → v1 → v0`** cleanly.

## 4. Claim Lifecycle & Reconciliation Rules
- **Inspection (`listRecoveryClaims`):** Read-only join of `swarm_recovery_claims` + `swarm_runs` + `swarm_reconciliation_events`. Flags `isStale` when unresolved age ≥ threshold (default 5 min; **informational only — never auto-released**). Exposes `outcomeKnown`, `unresolved`, `unresolvedReason`, `lastKnownTaskState`, `toolName`, `assignedAgentId`, `verificationStatus`, `errorReason`, `corrupted`, and `reconciliationHistory`.
- **Manual Reconciliation (`reconcileRecoveryClaim`):**
  - Requires `confirmed === true`, valid `outcome` (`CONFIRMED_COMPLETED` | `CONFIRMED_NOT_EXECUTED` | `OUTCOME_UNKNOWN`), non-empty `reason`, non-empty `evidenceRef`, exact `claimId`, and matching `expectedStatus` + `expectedUpdatedAt` (optimistic concurrency).
  - Runs atomically inside `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`, appending an immutable row to `swarm_reconciliation_events`.
  - Redacts secrets/JWTs/approval tokens in `reason` and `evidenceRef` before persistence.
  - `CONFIRMED_COMPLETED`: marks claim and task summary `COMPLETED` without replay.
  - `CONFIRMED_NOT_EXECUTED`: marks claim `CONFIRMED_NOT_EXECUTED` while preserving the claim row and audit history (never silently deletes and never auto-executes).
  - `OUTCOME_UNKNOWN`: preserves unresolved lock (`unresolved: true`, `outcomeKnown: false`).
- **Electron IPC (sender-authorized via `isAuthorizedSender`):**
  - `nova:swarm:list-recovery-claims`
  - `nova:swarm:reconcile-claim` (validates every field strictly before calling `SwarmHistoryStore`).
- **UI (`SwarmExecutionPanel.tsx`):** Compact **Recovery Claims** section inside the existing **History** view with `STALE` / `known` / `unknown` indicators and an explicit confirmation form (outcome selector, required reason, required evidence ref, confirmation checkbox). No automatic release or cleanup button.

## 5. Build & Automated Test Results
- **Desktop build & bundle:** PASS (`tsc -p tsconfig.json`, `bundle-swarm.cjs` → `dist/swarmRuntime.cjs`, `327.5kb`)
- **Frontend typecheck & build:** PASS (`tsc --noEmit`, `vite build` in `12.00s`)
- **Desktop & Swarm unit tests:** **43/43 PASS** (`shortcutManager.test.js`, `swarmRunner.test.js`, `backendAuthManager.test.js`, `swarmHistoryStore.test.js`, `656.80ms`)

New V1.3.6 test coverage (`swarmHistoryStore.test.ts`):
- Migration `v0 → v3`, rollback `v3 → v2 → v1 → v0`, re-apply, and `PRAGMA integrity_check === 'ok'`.
- Read-only claim inspection and stale-claim detection (no auto-release).
- Rejections for `EXPLICIT_CONFIRMATION_REQUIRED`, `REASON_REQUIRED`, `EVIDENCE_REF_REQUIRED`, `CLAIM_ID_MISMATCH`, and `STALE_CLAIM_STATE`.
- `CONFIRMED_COMPLETED` reconciliation, task state update, secret redaction (`nbappr_v1...`, JWT), and double-reconciliation rejection (`CLAIM_ALREADY_RECONCILED`).
- `CONFIRMED_NOT_EXECUTED` preserving claim record and audit history.
- `OUTCOME_UNKNOWN` preserving unresolved lock.

## 6. Live Cloned-SQLite Reconciliation Evidence
Executed against an isolated clone of `data/nova_ai.db` (zero real production claims touched):

```json
{
  "initialUnresolvedCount": 3,
  "r1CompletedOk": true,
  "r1StaleRejected": true,
  "r1StaleError": "CLAIM_ALREADY_RECONCILED:CONFIRMED_COMPLETED",
  "r2BadClaimRejected": true,
  "r2BadClaimError": "CLAIM_ID_MISMATCH",
  "r2NotExecutedOk": true,
  "r3UnknownOk": true,
  "finalUnresolvedCount": 1,
  "finalStatuses": {
    "t3": "OUTCOME_UNKNOWN(history=1)",
    "t2": "CONFIRMED_NOT_EXECUTED(history=1)",
    "t1": "CONFIRMED_COMPLETED(history=1)"
  },
  "clonedDbIntegrity": { "ok": true, "result": "ok" },
  "realNovaDbIntegrity": { "ok": true, "result": "ok" },
  "realNovaDbSchemaVersion": 3,
  "realNovaDbClaimsCount": 0
}
```

## 7. Known Limitations
- Interactive click-through of the **Recovery Claims** section inside the authenticated Electron UI was not executed because `#/agents` is protected by the permanent startup auth gate and `data/nova_ai.db` has no registered user account (no auth bypass or fabricated credentials used).
- `evidenceRef` is recorded and redacted for operator auditability; Nova intentionally does not treat arbitrary operator-entered text as automated cryptographic proof of OS state.

## 8. Final Verdict
**PARTIAL** — Migration v3, rollback, read-only inspection, stale detection, atomic optimistic-locking reconciliation, secret redaction, IPC validation, builds, 43/43 automated tests, and live cloned-SQLite validation all passed. Interactive authenticated UI click-through remains untested pending a registered account.
