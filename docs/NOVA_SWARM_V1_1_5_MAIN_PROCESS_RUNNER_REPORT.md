# Nova AI — Swarm V1.1.5: Secure Electron Main-Process Runner Report

**Date:** 2026-12-27  
**Repository:** `C:\Projects\Nova-AI`  
**FINAL VERDICT:** **PARTIAL** *(trusted IPC boundary, `SwarmApprovalBroker`, sender validation, fail-closed `SwarmExecutionPanel`, desktop/frontend builds, desktop tests `5/5`, and real Windows Swarm E2E `9/9` all passed; direct bundling of the ESM `.js`-specifier `SwarmOrchestrator`/`NativeBridgeServer` tree into Electron's CommonJS `main.ts` build is explicitly gated rather than exposing secrets to the renderer)*

---

## 1. Files Created & Modified

- **Created:** `apps/desktop/src/swarmRunner.ts`
  - `SwarmApprovalBroker` + `computeCanonicalArgsHash(...)` holding run state and pending approvals in main-process memory.
  - Enforces binding to `runId`, `taskId`, `toolName`, canonical `argsHash`, `expiresAtMs`, and single-use `consumed` flag.
  - Rejects stale runs, unknown approvals, replays (`APPROVAL_REPLAYED`), expired approvals (`APPROVAL_EXPIRED`), and argument mismatches (`APPROVAL_ARGS_MISMATCH`).
  - Fails closed on cancel, timeout, finish, and `dispose()`.
- **Created:** `apps/desktop/src/swarmRunner.test.ts`
  - Tests state survival, hash mismatch rejection, single-use approve, replay rejection, reject, cancel, and timeout fail-closed behavior.
- **Modified:** `apps/desktop/src/main.ts`
  - Added `isAuthorizedSender(event)` (`event.senderFrame === mainWindow?.webContents.mainFrame`).
  - Added validated IPC handlers: `nova:swarm:get-state`, `nova:swarm:start`, `nova:swarm:cancel`, `nova:swarm:approve`.
  - Disposes `swarmBroker` on `will-quit`.
- **Modified:** `apps/desktop/src/preload.ts`
  - Exposed only narrow, validated Swarm methods (`startSwarm`, `cancelSwarm`, `respondSwarmApproval`, `getSwarmState`, `onSwarmEvent`, `onSwarmApprovalRequest`) via `contextBridge`.
- **Modified:** `apps/frontend/src/features/companion/types/desktopBridge.ts`
  - Added optional typed Swarm IPC method signatures.
- **Modified:** `apps/frontend/src/features/swarm/components/SwarmExecutionPanel.tsx`
  - Removed direct `new SwarmOrchestrator(...)` construction from the renderer.
  - Uses `window.novaDesktop` IPC exclusively; disables execution with an explicit browser-only notice when `window.novaDesktop.startSwarm` is unavailable.

---

## 2. Verification Results

| Check | Result |
|---|---|
| `@nova-ai/desktop` TypeScript (`tsc -p tsconfig.json`) | **PASS** (exit `0`) |
| `@nova-ai/desktop` unit tests (`shortcutManager.test.js` + `swarmRunner.test.js`) | **PASS** (`5 passed, 0 failed`) |
| Frontend TypeScript (`tsc --noEmit`) | **PASS** (`TSC_EXIT:0`) |
| Frontend production build (`tsc -b && vite build`) | **PASS** (`BUILD_EXIT:0`, `✓ built in 16.16s`) |
| Real Windows Swarm E2E (`scripts/runSwarmTests.ts`, `BypassSandbox: true`) | **PASS** (`9/9 PASSED`, `5/5 tasks / 100% readiness`) |

---

## 3. Remaining Blocker (Documented Honestly)

- `apps/frontend/src/features/**` uses ESM `.js`-extension relative imports (`../../file-system/adapters/windowsFileSystemAdapter.js`), while `apps/desktop/tsconfig.json` compiles `src/` as CommonJS (`"module": "CommonJS"`, `"rootDir": "src"`). Because `nova:swarm:start` cannot yet directly import `SwarmOrchestrator` and `NativeBridgeServer` without unified ESM/CJS bundling (or a shared workspace package), `nova:swarm:start` cleanly returns `SWARM_RUNTIME_NOT_BUNDLED_IN_MAIN` rather than exposing any secret to the renderer.
