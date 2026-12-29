# Nova Swarm V1.3.5 — Persistent Execution History & Recovery Report

**Date:** 2026-12-29  
**Repository:** `C:\Projects\Nova-AI`  
**Final Verdict:** **PARTIAL** (all SQLite persistence, versioned migration/rollback, secret redaction, safe recovery evaluation, builds, 40/40 automated tests, live SQLite persistence/restart/recovery validation, and Electron IPC probe passed; interactive authenticated click-through of the History UI tab inside Electron was skipped because `#/agents` is protected by the permanent startup auth gate with no registered user account)

## 1. Exact Files Changed
- `apps/desktop/src/swarmHistoryStore.ts` (new)
- `apps/desktop/src/swarmHistoryStore.test.ts` (new)
- `apps/desktop/src/main.ts`
- `apps/desktop/src/preload.ts`
- `apps/desktop/src/swarmRuntimeTypes.ts`
- `apps/desktop/package.json`
- `apps/frontend/src/features/companion/types/desktopBridge.ts`
- `apps/frontend/src/features/swarm/components/SwarmExecutionPanel.tsx`

No authentication modules, auth gate, second database, or unrelated features were modified.

## 2. Database Schema & Versioned Migration
Reused the existing SQLite database **`data/nova_ai.db`** via Node.js built-in `node:sqlite` (`DatabaseSync`, confirmed available in both Node `v26.12.1` and Electron 35.7.5 `v22.16.0` — zero new npm dependencies and zero second database).

Configured with `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`, `PRAGMA journal_mode = WAL`, and atomic `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` transactions.

- **`swarm_schema_migrations`** (`version INTEGER PRIMARY KEY`, `applied_at TEXT NOT NULL`) — currently at version `1`. Supports `rollbackMigration(0)` cleanly.
- **`swarm_runs`** — `run_id`, `swarm_id`, `mission_id`, `goal`, `status` (`RUNNING` | `COMPLETED` | `FAILED` | `CANCELLED` | `INTERRUPTED`), `created_at`, `started_at`, `completed_at`, `duration_seconds`, `tasks_completed`, `total_tasks`, `execution_waves_json`, `tasks_json`, `handoffs_json`, `summary`, `failure_reason`, `recovery_status`. Indexed on `created_at DESC` and `status`.
- **`swarm_run_trace`** — `id`, `run_id` (FK `ON DELETE CASCADE`), `sequence`, `event_id`, `task_id`, `agent_id`, `event_type`, `status`, `timestamp`, `message`, `metadata_json`. Indexed on `(run_id, sequence)`.
- **Retention & Bounds:** `MAX_RETAINED_RUNS = 100`, `MAX_PERSISTED_TRACE_EVENTS = 250`.

## 3. Persistence Architecture & Redaction
- On `app.whenReady()`, `main.ts` initializes `SwarmHistoryStore` against `data/nova_ai.db` and invokes `markInterruptedRuns(roster)` so any leftover `RUNNING` run becomes `INTERRUPTED` with recovery status computed.
- `nova:swarm:start` persists `saveRunStart({ runId, goal })`.
- On run completion/failure/cancellation, `finalizeRun(...)` persists the sanitized task summaries, waves, verified handoffs, and trace atomically.
- **Secret Redaction Before Persistence:** All strings/metadata pass through `redactForPersistenceString` / `redactForPersistenceValue` (scrubs `token`, `secret`, `password`, `authorization`, `apiKey`, `jwt`, `cookie`, `credential`, `sessionToken`, `approvalToken`, plus `eyJ...` JWT and `nbappr_v1...` token patterns).
- **Graceful Degradation:** If SQLite is unavailable/closed/corrupt, reads/writes return safe fallbacks without throwing or blocking live Swarm execution.
- **IPC Channels (all sender-authorized via `isAuthorizedSender`):**
  - `nova:swarm:list-history` (`limit?`, `status?`)
  - `nova:swarm:get-history-run` (`runId`)
  - `nova:swarm:assess-recovery` (`runId`)

## 4. Safe Recovery Rules (`assessRunRecovery`)
- Persisted state is **never** treated as authorization or approval.
- `COMPLETED` tasks → **`SKIP_COMPLETED`** (never replayed, read-only or side-effecting).
- Incomplete side-effecting tasks (`filesystem.create_directory`, `filesystem.create_file`, `filesystem.write_file`, or unknown tools) → **`MANUAL_REVIEW_REQUIRED`** (`requiresFreshApproval: true`).
- Incomplete read-only tasks (`system.get_info`, `system.process_list`, `filesystem.read_file`) with available capable agent and valid dependencies → **`ELIGIBLE_READ_ONLY`**.
- Unavailable agent, missing capability, or invalid dependency → **`BLOCKED`**.
- Corrupted/incomplete JSON records → **`CORRUPTED_OR_INCOMPLETE_RECORD`** (`canAutoRecoverReadOnly: false`, `requiresManualReview: true`).

## 5. Build & Automated Test Results
- **Desktop build & bundle:** PASS (`tsc -p tsconfig.json`, `bundle-swarm.cjs` → `dist/swarmRuntime.cjs`, `322.9kb`)
- **Frontend typecheck & build:** PASS (`tsc --noEmit`, `vite build` in `14.18s`)
- **Desktop & Swarm unit tests:** **40/40 PASS** (`shortcutManager.test.js`, `swarmRunner.test.js`, `backendAuthManager.test.js`, `swarmHistoryStore.test.js`, `754.03ms`)

New V1.3.5 tests (`swarmHistoryStore.test.ts`):
- Migration `v0 → v1`, `PRAGMA integrity_check === 'ok'`, rollback `v1 → v0`, and re-apply.
- Run/trace persistence, secret redaction, trace cap (`2`), retention cap (`2`), and status filtering.
- Simulated restart (close + reopen) marking `RUNNING` → `INTERRUPTED` and classifying `SKIP_COMPLETED`, `ELIGIBLE_READ_ONLY`, `MANUAL_REVIEW_REQUIRED`, and `BLOCKED`.
- Corrupted JSON record fail-closed recovery and unavailable/disposed DB graceful degradation.

## 6. Live Validation Evidence

### A. Live SQLite Clone + Real `SwarmOrchestrator` + Real `NativeBridgeServer`
```json
{
  "persistedStatus": "COMPLETED",
  "restoredTraceCount": 8,
  "interruptedMarked": 1,
  "interruptedStatus": "INTERRUPTED",
  "recoveryDecisions": {
    "t-done-se": "SKIP_COMPLETED(approval=false)",
    "t-uncertain-se": "MANUAL_REVIEW_REQUIRED(approval=true)",
    "t-eligible-ro": "ELIGIBLE_READ_ONLY(approval=false)"
  },
  "recoveredReadOnlyExecStatus": "COMPLETED",
  "recoveredReadOnlyCompleted": "1/1",
  "hasSecretLeak": false,
  "clonedDbIntegrity": { "ok": true, "result": "ok" },
  "realNovaDbIntegrity": { "ok": true, "result": "ok" },
  "realNovaDbSchemaVersion": 1
}
```

### B. Live Electron 35.7.5 CDP Probe
```json
{
  "href": "file:///C:/Projects/Nova-AI/apps/frontend/dist/index.html#/auth",
  "authAuthenticated": false,
  "histOk": true,
  "runCount": 0,
  "hasSecret": false
}
```

## 7. Known Limitations
- Interactive click-through of the new **History** tab inside the authenticated Electron UI was not performed because the permanent startup auth gate blocks `#/agents` and `data/nova_ai.db` has no registered user account (no auth bypass or fabricated credentials used).
- `node:sqlite` emits an `ExperimentalWarning` in Electron 35.7.5 (`Node.js v22.16.0`), though it functions cleanly without flags.
- Recovery currently performs safe assessment (`assessRunRecovery`) and returns exact per-task decisions; a one-click UI button to re-dispatch eligible read-only tasks was intentionally deferred to keep V1.3.5 minimal and fail-closed.

## 8. Final Verdict
**PARTIAL** — Durable SQLite persistence in the existing `data/nova_ai.db`, versioned migration/rollback, secret redaction, interrupted-run detection, safe recovery assessment, builds, 40/40 automated tests, live SQLite/NativeBridge validation, and Electron IPC probe all passed. Authenticated interactive History UI click-through remains untested pending a registered account.
