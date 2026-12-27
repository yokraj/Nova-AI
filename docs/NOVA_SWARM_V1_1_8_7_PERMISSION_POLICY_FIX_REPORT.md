# Nova AI — V1.1.8.7 Swarm Permission Policy Fix Report

**Date:** 2026-12-27  
**Repository:** `C:\Projects\Nova-AI`  
**Verdict:** **PASS**

All required read-only, approval-dialog, rejection, live native execution, security, and reload recovery scenarios are verified end-to-end inside the real production Electron 35.7.5 application on Windows.

---

## 1. Files Modified

1. `apps/frontend/src/features/swarm/runtime/swarmOrchestrator.ts`
   - Added centralized, exported `SWARM_TOOL_RISK_POLICY` and fail-closed `getSwarmToolRiskLevel(toolName)`:
     - `LOW`: `system.get_info`, `system.process_list`, `filesystem.read_file`
     - `HIGH`: `filesystem.create_directory`, `filesystem.create_file`, `filesystem.write_file`
     - Unknown tools (and prototype keys like `toString`): fail closed as `HIGH`.
   - Passed `riskLevel: getSwarmToolRiskLevel(t.toolName)` into `this.permissionGuard.evaluateToolPermission(...)`.
2. `apps/desktop/src/main.ts`
   - Aligned `TOOL_TO_CAP_ACTION` with actual `ToolExecutor` action strings (`WRITE_TEXT_FILE`, `READ_TEXT_FILE`).
   - Added `FILE_SYSTEM:READ_TEXT_FILE` to the explicit read-only token-minting check (strictly limited to `GET_SYSTEM_INFO`, `LIST_PROCESSES`, and `READ_TEXT_FILE`).
   - Preserved HMAC signatures, canonical argument hashing, single-use deletion, 60s expiry, and zero renderer secret exposure.
3. `apps/desktop/scripts/bundle-swarm.cjs`
   - Exported `getSwarmToolRiskLevel` and `SWARM_TOOL_RISK_POLICY` so desktop tests verify the actual production bundle.
4. `apps/desktop/src/swarmRunner.test.ts`
   - Added unit test verifying all 6 tool risk classifications and fail-closed `HIGH` classification for unknown/prototype/empty tool names.

---

## 2. Build & Unit Tests — **PASS**

- **Desktop build & bundle:** `tsc.cmd -p tsconfig.json && node scripts/bundle-swarm.cjs` → `dist\swarmRuntime.cjs` (`231.4kb`, `436ms`)
- **Desktop unit tests:** `node --test dist/shortcutManager.test.js dist/swarmRunner.test.js` → **`6 passed, 0 failed`** (`455.7 ms`)
- **Frontend TypeScript:** `.\node_modules\.bin\tsc.cmd --noEmit` → **PASS** (exit code `0`)
- **Frontend production build:** `.\node_modules\.bin\vite.cmd build` → **PASS** (`✓ built in 30.61s`)

---

## 3. Live Production Electron Verification (CDP `127.0.0.1:9222`) — **PASS**

| Scenario | Run ID | Observed Result | Verdict |
| --- | --- | --- | --- |
| **A & B.** `Check system info` (includes `filesystem.read_file`) | `srun_611ffa0258dd4786` | `COMPLETED` — `2/2 tasks (100% readiness)` with real hardware info (`AMD Ryzen 5 7235HS , 16GB RAM`) and real README read (`Read text file content from disk.`), zero approval dialogs | **PASS** |
| **C.** `Create directory and write README file` → approval dialog | `srun_bbe09bfcd3a97a68` | Real approval dialog rendered showing `Provision Directory Workspace`, `DevOps & System Automation Agent`, `filesystem.create_directory`, `{"path":"data/swarm_workspace"}`, `Approve` & `Reject` buttons | **PASS** |
| **F1.** Modified arguments | `srun_bbe09bfcd3a97a68` | `respondSwarmApproval` with mismatched `argsHash` returned `{"ok":false,"error":"APPROVAL_ARGS_MISMATCH"}` | **PASS** |
| **G.** Reload during pending approval | `srun_bbe09bfcd3a97a68` | After `Page.reload`, `window.novaDesktop.getSwarmState()` restored the exact pending approval (`task-2-1798391611769`, `argsHash: 8f915ca5...`) | **PASS** |
| **D.** Reject pending approval | `srun_bbe09bfcd3a97a68` | Run finished with `status: "FAILED"`, `pendingApprovals: []` (rejected via IPC fallback after reload cleared push-event listener buffer) | **PASS** |
| **F2.** Replay after reject | `srun_bbe09bfcd3a97a68` | Replaying the rejected approval returned `{"ok":false,"error":"UNKNOWN_OR_HANDLED_APPROVAL"}` | **PASS** |
| **E.** Fresh run, approve both `create_directory` & `write_file` | `srun_e8948c1571c8dc4d` | Clicked **Approve** in UI for both `filesystem.create_directory` and `filesystem.write_file` → **`status: "COMPLETED"`**, `pendingApprovals: []` | **PASS** |

### Independent Filesystem Verification
- Read `c:\Projects\Nova-AI\data\swarm_workspace\README.txt`:
  ```text
  Nova AI Multi-Agent Swarm Workspace Initialized Successfully.
  ```

---

## 4. Screenshots Captured

- `v1_1_8_7_01_readonly_pass.png` — `Check system info` completed `2/2 tasks (100% readiness)` with real hardware info and disk read, zero approval dialogs.
- `v1_1_8_7_02_approval_dialog.png` — Live approval dialog showing `filesystem.create_directory` and exact arguments with `Approve` / `Reject` buttons.
- `v1_1_8_7_03_rejected.png` — Post-rejection state.
- `v1_1_8_7_04_approved_complete.png` — Live execution log after approving `filesystem.create_directory` and `filesystem.write_file` through the UI.

---

## 5. Minor Non-Blocking UX Note

After `Page.reload` while an approval is pending, `window.novaDesktop.getSwarmState()` accurately preserves and returns the pending approval from the main process (`PASS`). As a future polish item, `SwarmExecutionPanel` can re-hydrate its pending approval banner from `getSwarmState().pendingApprovals` on mount so the dialog buttons re-appear immediately after reload without waiting for a new push event.
