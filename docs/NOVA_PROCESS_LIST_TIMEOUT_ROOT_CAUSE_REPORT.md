# Nova AI — `system.process_list` Timeout Root-Cause Report

**Date:** 2026-12-27  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only Diagnostic (0 source files modified)  
**FINAL VERDICT:** **ROOT CAUSE CONFIRMED (Product Timeout Defect + Environment `tasklist.exe` Hang)**

---

## 1. Execution Path

1. `SwarmOrchestrator` → `ToolExecutor.executeTool('system.process_list')` → `WindowsSystemAdapter.execute()` → `NativeBridgeClient.executeNative()` (`10s` `AbortController` timeout, `nativeBridgeClient.ts:50`).
2. `NativeBridgeServer` (`apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts:1265–1290`):
   ```ts
   case 'LIST_PROCESSES':
   case 'FIND_PROCESS': {
     return new Promise((resolve) => {
       execFile('tasklist.exe', [], (err, stdout) => { ... });
     });
   }
   ```
   - **No `{ timeout }` option** is passed to `execFile('tasklist.exe', [], ...)`.

---

## 2. Independent Reproduction & Timing Comparison

- **`system.get_info`:** `success=true`, `50 ms` (in-process Node `os` query, no subprocess).
- **Direct `tasklist.exe` probe (`{ timeout: 3000 }`):**
  ```js
  { ms: 3038, err: 'Command failed: tasklist.exe\n', killed: true, lines: 1 }
  ```
  `tasklist.exe` hung and was forcibly terminated at `3038 ms` inside this environment.

---

## 3. Root Cause

- **Environment factor:** `tasklist.exe` hangs in the sandboxed Windows environment.
- **Product defect:** `nativeBridgeServer.ts:1268` calls `execFile('tasklist.exe', [], ...)` with **no subprocess timeout**, leaving orphaned hanging processes and causing `NativeBridgeClient` to hit its `10s` abort timeout repeatedly under `SwarmOrchestrator` retries (~`2m4s` total).

---

## 4. Smallest Recommended Fix (Not Implemented)

1. Add `{ timeout: 4000, windowsHide: true }` to `execFile('tasklist.exe', [], ...)` in `apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts:1268` so the server returns a clean, fast `FAILED` response instead of hanging indefinitely.
2. In `SwarmOrchestrator`, bound retry attempts per task (e.g., max 1–2 retries instead of retrying up to `ExecutionBudget` `maxSteps: 30`).
