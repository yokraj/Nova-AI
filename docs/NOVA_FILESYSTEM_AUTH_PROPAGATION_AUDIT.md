# Nova AI — Filesystem Authentication & Approval Propagation Audit

**Date:** 2026-12-27  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only (0 files modified, moved, or deleted)  
**FINAL VERDICT:** **IMPLEMENTATION READY**

---

## 1. Exact Filesystem Execution Path & Missing Propagation Points

1. `SwarmOrchestrator` → `ToolExecutor.executeTool()` (`apps/frontend/src/features/ai-runtime/tool-router/toolExecutor.ts:20–125`):
   - `filesystem.create_directory` (`CREATE_DIRECTORY`)
   - `filesystem.create_file` (`CREATE_FILE`)
   - `filesystem.write_file` (`WRITE_TEXT_FILE`)
   - `filesystem.read_file` (`READ_TEXT_FILE`)
   - **Gap 1:** None of these `4` branches inject `sessionToken: this.getSessionToken()` or `approvalToken: this.getApprovalToken(...)` into `ExecutionRequest`.
2. `WindowsFileSystemAdapter.execute()` (`apps/frontend/src/features/file-system/adapters/windowsFileSystemAdapter.ts:65–100`):
   - **Gap 2:** Reads `request.parameters?.bridgeSessionToken` / `request.parameters?.sessionToken`, **ignoring** top-level `request.sessionToken`. When missing, it returns `status: 'DENIED'`, `error: 'MISSING_BRIDGE_SESSION'`.
   - **Gap 3:** Does **not** forward `request.approvalToken` into `NativeBridgeRequest.authorization.approvalToken`.

---

## 2. Canonical Binding for Filesystem Approval Tokens

`NativeBridgeServer.verifyApprovalToken()` computes `computeNativeBridgeArgsHash(capability, action, target, parameters)` using:
- `capability`: `'FILE_SYSTEM'`
- `action`: `'CREATE_DIRECTORY' | 'CREATE_FILE' | 'WRITE_TEXT_FILE' | 'READ_TEXT_FILE'`
- `target`: `{ rawTarget: request.target, resolvedPath: primaryPath }`
- `parameters`: `{ destinationPath: secPath, contentPayload: request.parameters?.content, pattern: request.parameters?.pattern, extension: request.parameters?.extension }`

Each filesystem operation requires its own single-use approval token bound to those exact canonical fields.

---

## 3. Minimal Implementation Plan (Not Executed)

1. **`apps/frontend/src/features/file-system/adapters/windowsFileSystemAdapter.ts`:**
   - Check `request.sessionToken` in addition to `request.parameters?.bridgeSessionToken` / `request.parameters?.sessionToken`.
   - Forward `request.approvalToken?.trim()` into `NativeBridgeRequest.authorization.approvalToken` when present.
2. **`apps/frontend/src/features/ai-runtime/tool-router/toolExecutor.ts`:**
   - Inject `sessionToken: this.getSessionToken()` and per-operation `approvalToken: this.getApprovalToken(...)` (matching the exact canonical `target` & `parameters` built by `WindowsFileSystemAdapter`) into all `4` `filesystem.*` branches.

---

## 4. Other Affected Adapters & Security Notes

- **Other adapters still holding hardcoded `sessionToken: ''`:** `windowsApplicationAdapter.ts`, `stepIdempotencyEngine.ts`, `cdpClient.ts`, `windowsWindowAdapter.ts`, `windowsScreenAdapter.ts`, `windowsMouseAdapter.ts`, `windowsKeyboardAdapter.ts`, `screenProvider.ts`, `localVisionProvider.ts`.
- **Ephemeral Secret Scope:** The `crypto.randomBytes(32).toString('hex')` `approvalSecret` exists strictly inside `apps/frontend/scripts/runSwarmTests.ts` for the isolated test `NativeBridgeServer` instance and does not affect production approval behavior.
- **Swarm Timeout:** In `runSwarmTests.ts`, once `system.get_info` and `system.process_list` passed auth and approval, downstream `filesystem.*` tasks could not complete within 60s inside the sandbox.
