# Nova AI — V1.1.8.5 Minimal Approval Propagation Fix Report

**Date:** 2026-12-27  
**Repository:** `C:\Projects\Nova-AI`  
**Verdict:** **PARTIAL** *(confirmed `approvedTasks` key mismatch fixed, rebuilt, unit-tested, and live Electron security/reload checks verified; live GUI Approve/Reject dialog still requires a task where `permissionGuard.evaluateToolPermission()` returns `requiresApproval: true`)*

---

## 1. Change Applied

**File modified:** `apps/desktop/src/main.ts`

Added an explicit `TOOL_TO_CAP_ACTION` map so `approvalHandler` inserts the same canonical `${capability}:${action}` identity that `approvalTokenProvider` looks up and deletes (preserving single-use consumption, HMAC signing, canonical args hash, and 60s expiry):

```ts
const TOOL_TO_CAP_ACTION: Record<string, string> = {
  'system.get_info': 'SYSTEM_CONTROL:GET_SYSTEM_INFO',
  'system.process_list': 'SYSTEM_CONTROL:LIST_PROCESSES',
  'filesystem.create_directory': 'FILE_SYSTEM:CREATE_DIRECTORY',
  'filesystem.create_file': 'FILE_SYSTEM:CREATE_FILE',
  'filesystem.write_file': 'FILE_SYSTEM:WRITE_FILE',
  'filesystem.read_file': 'FILE_SYSTEM:READ_FILE',
};
```

In `approvalHandler`:
```ts
const approved = await pendingPromise;
if (approved) {
  approvedTasks.add(TOOL_TO_CAP_ACTION[req.toolName] ?? req.toolName);
}
return { approved };
```

No secrets or tokens are exposed to the renderer.

---

## 2. Why Previous Task 2 (`Verify Swarm Output Integrity`) Had No Approval Dialog

Inspected `apps/frontend/src/features/swarm/planner/swarmTaskDecomposer.ts:113` and `swarmOrchestrator.ts:154-160`:
- Task 2 invokes `filesystem.read_file` on `data/swarm_workspace/README.txt`.
- `SwarmOrchestrator` only calls `approvalHandler` when `permissionGuard.evaluateToolPermission(...)` returns `requiresApproval: true`.
- Because `filesystem.read_file` is not flagged as `requiresApproval` by the permission guard, `approvalHandler` is never called before `ToolExecutor` calls `approvalTokenProvider`.

---

## 3. Build & Unit Tests — **PASS**

- `apps/desktop`: `tsc.cmd -p tsconfig.json && node scripts/bundle-swarm.cjs` → `dist\swarmRuntime.cjs` (`230.7kb`, `588ms`)
- Desktop unit tests (`node --test dist/shortcutManager.test.js dist/swarmRunner.test.js`): **`5 passed, 0 failed`** (`553.7 ms`)
  - Includes `SwarmApprovalBroker approves valid matching request once and rejects replay`
  - Includes `SwarmApprovalBroker fails closed on reject, cancel, and timeout`

---

## 4. Live Electron Verification (CDP `127.0.0.1:9222`)

- **Run:** `srun_659ff61bb8e5e315` for goal `"Create folder and write README file"`
  - Status: `FAILED` (failed closed; `pendingApprovals: []`)
- **Invalid/unauthorized approval check:**
  - `window.novaDesktop.respondSwarmApproval({ runId: 'r', taskId: 't', argsHash: 'bad', approved: true })`
  - Returned: `{"ok":false,"error":"STALE_OR_UNKNOWN_RUN"}` (**PASS — fails closed**)
- **Renderer reload recovery:**
  - After `Page.reload`, `window.novaDesktop.getSwarmState()` restored `{ ok: true, runId: "srun_659ff61bb8e5e315", status: "FAILED", pendingApprovals: [] }` (**PASS**)
- **Live GUI Approve/Reject dialog:** **UNTESTED** (neither test goal emitted a `pendingApproval` in the current permission-guard rules).
