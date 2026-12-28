# Nova AI — Swarm V1.1.10 Approval Identity Hardening Report

**Date:** 2026-12-28  
**Repository:** `C:\Projects\Nova-AI`  
**Git operations:** None (per request)  
**Verdict:** **PASS**

The `approvedTasks` identity limitation identified in `docs/NOVA_SWARM_V1_1_9_FINAL_ACCEPTANCE_AUDIT.md` is resolved. Every user approval in Electron's main process is now bound to the exact composite identity:

```text
${runId}:${taskId}:${argsHash}
```

---

## 1. Phase 1 Audit Summary

- Previously, `apps/desktop/src/main.ts` stored approved tasks in a `Set<string>` keyed only by `${capability}:${action}` (via `TOOL_TO_CAP_ACTION`).
- Two parallel tasks calling the same tool (e.g., two `filesystem.write_file` tasks with different paths) could race and consume each other's approval entry.
- `ToolExecutor` (`apps/frontend/src/features/ai-runtime/tool-router/toolExecutor.ts`) already had `toolCall.callId` (`call-${taskId}`), `toolName`, and `args` available at every tool call site.

---

## 2. Files Modified (Minimal Fix)

1. `apps/desktop/src/swarmRunner.ts`
   - Added `buildApprovalIdentity(runId, taskId, argsHash)` returning `` `${runId}:${taskId}:${argsHash}` ``.
   - Added `ApprovedTaskLedger` with `record(runId, taskId, argsHash, ttlMs = 60_000)`, single-use expiring `consume(runId, taskId, argsHash, nowMs)`, and `clear()`.
   - Lookup always deletes the entry on attempt (strict single-use semantics), even if expired.
2. `apps/frontend/src/features/ai-runtime/tool-router/toolExecutor.ts`
   - Added optional `callId?: string`, `toolName?: string`, and `toolArguments?: Record<string, any>` to `ApprovalTokenProvider` context (backward compatible).
   - Forwarded `callId: toolCall.callId`, `toolName`, and `toolArguments: args` on all four `filesystem.*` tool calls.
3. `apps/desktop/src/main.ts`
   - Replaced `const approvedTasks = new Set<string>()` with `const approvedTasks = new ApprovedTaskLedger()`.
   - Removed the obsolete `TOOL_TO_CAP_ACTION` map.
   - `approvalHandler` records `approvedTasks.record(runId, req.taskId, argsHash, 60_000)` only when `approved === true`.
   - `approvalTokenProvider` derives `taskId` from `ctx.callId`, computes `argsHash = computeCanonicalArgsHash(ctx.toolName, ctx.toolArguments || {})`, and fails closed unless `approvedTasks.consume(runId, taskId, argsHash)` succeeds.
   - Calls `approvedTasks.clear()` in `.finally()` on run completion/failure/cancellation.
   - Preserved HMAC-SHA256 signing, 60s expiry, IPC sender authorization, and zero renderer secret exposure.
4. `apps/desktop/src/swarmRunner.test.ts`
   - Added `ApprovedTaskLedger enforces runId:taskId:argsHash isolation, single-use, and expiry` covering all 8 required scenarios:
     1. Exact `${runId}:${taskId}:${argsHash}` format check.
     2. Parallel tasks using the same tool cannot consume each other's approval.
     3. Different arguments for identical tools are isolated.
     4. Cross-run approval isolation (`run-2` cannot consume `run-1`).
     5. Matching approval succeeds once.
     6. Replayed approval is rejected.
     7. Expired approval is rejected and deleted.
     8. `clear()` invalidates remaining approvals on run end/cancel.

---

## 3. Validation Results — **PASS**

- **Desktop TypeScript & Swarm bundle:** `tsc.cmd -p tsconfig.json && node scripts/bundle-swarm.cjs` → `dist\swarmRuntime.cjs` (`231.7kb`, `93ms`)
- **Desktop unit tests:** `node --test dist/shortcutManager.test.js dist/swarmRunner.test.js` → **`7 passed, 0 failed`** (`213.35 ms`)
- **Frontend TypeScript:** `.\node_modules\.bin\tsc.cmd --noEmit` → **PASS** (exit code `0`)
- **Frontend production build:** `.\node_modules\.bin\vite.cmd build` → **PASS** (`✓ built in 14.76s`)

### Live Production Electron Validation (CDP `127.0.0.1:9222`) — **PASS**

| Scenario | Run ID | Result |
| --- | --- | --- |
| Read-only `Check system info` | `srun_0a4e26ae20ef38be` | **`COMPLETED`** (no unnecessary approval dialogs) |
| Approval dialog (`filesystem.create_directory`) | `srun_84f8dc96d014b067` | Dialog rendered with exact task/args |
| Modified arguments | `srun_84f8dc96d014b067` | Rejected: `APPROVAL_ARGS_MISMATCH` |
| Renderer reload mid-approval | `srun_84f8dc96d014b067` | Exact pending dialog restored |
| Reject on restored dialog | `srun_84f8dc96d014b067` | **`clicked: true`** → `FAILED` |
| Replay after reject | `srun_84f8dc96d014b067` | Rejected: `UNKNOWN_OR_HANDLED_APPROVAL` |
| Fresh run, approve `create_directory` & `write_file` | `srun_0d448392dbee0fc9` | **`COMPLETED`** (both approved via UI) |

---

## 4. Limitations

- `ApprovedTaskLedger` is in-memory per run (survives renderer reload, not full Electron process restart).
- Full standalone Windows Swarm E2E (`scripts/runSwarmTests.ts`) was not re-run in this turn.
