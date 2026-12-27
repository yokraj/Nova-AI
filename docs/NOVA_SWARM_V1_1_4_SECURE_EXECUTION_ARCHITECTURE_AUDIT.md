# Nova AI — Swarm V1.1.4: Secure Execution Architecture Audit

**Date:** 2026-12-27  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only (0 source files modified)  
**RECOMMENDED ARCHITECTURE:** **Option A — Electron Main-Process Runner** *(lowest risk, zero TypeScript logic duplication, keeps all privileged secrets strictly inside the trusted main process)*

---

## 1. Existing Process Architecture & Trust Boundary

```text
[React Renderer (Untrusted UI)]
  SwarmExecutionPanel.tsx  ──(IPC: contextBridge, NO secrets)──▶  [Electron Main (Trusted)]
                                                                     ├── NativeBridgeServer (sessionSecret, approvalSecret)
                                                                     ├── SwarmOrchestrator (TypeScript)
                                                                     ├── ToolExecutor (TypeScript)
                                                                     └── Single-use approval minting on explicit user click
```

- **Electron Security Baseline:** `apps/desktop/src/main.ts` already enforces `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`; `apps/desktop/src/preload.ts` exposes validated `contextBridge.exposeInMainWorld('novaDesktop', ...)`.
- **Swarm Runtime:** `SwarmOrchestrator`, `ToolExecutor`, `WindowsSystemAdapter`, `WindowsFileSystemAdapter`, and `NativeBridgeServer` are already pure TypeScript/Node.js modules with zero React/DOM dependencies.

---

## 2. Option Comparison

| Criterion | Option A — Electron Main Runner | Option B — FastAPI Backend Broker |
|---|---|---|
| Code reuse | **High** (reuses existing TS `SwarmOrchestrator` & `ToolExecutor` directly) | **Low** (requires rewriting TS Swarm logic in Python or managing a Node bridge) |
| Secret isolation | **Strong** (`sessionSecret` / `approvalSecret` stay in Electron main) | **Strong** (secrets stay in FastAPI backend) |
| Renderer reload survival | **Yes** (main process owns active run state) | **Yes** (backend owns active run state) |
| Browser-only (non-Electron) support | No | **Yes** |
| Estimated scope | Small (`main.ts`, `preload.ts`, `desktopBridge.ts`, `SwarmExecutionPanel.tsx`) | Large (new FastAPI router, DB models, Python Swarm port, WS events) |

---

## 3. Recommended Migration Sequence (Option A)

1. Start/own `NativeBridgeServer` lifecycle inside `apps/desktop/src/main.ts` (clean shutdown on `will-quit`).
2. Add validated `ipcMain.handle` channels: `nova:swarm:start`, `nova:swarm:cancel`, `nova:swarm:approve` (taking `{ taskId, approved }`).
3. Mint a single-use `nbappr_v1.*` approval token **inside Electron main only after** receiving an explicit `approved: true` IPC decision from the user for that exact `taskId` and canonical arguments.
4. Stream sanitized events (`nova:swarm:event`, `nova:swarm:approval-request`) to `SwarmExecutionPanel.tsx` via `preload.ts`.
5. Keep `SwarmExecutionPanel.tsx` fail-closed when `window.novaDesktop` is absent (browser-only mode).

---

## 4. Required Regression Tests

- Renderer cannot access `sessionSecret` or `approvalSecret`.
- Unapproved / rejected / cancelled / timed-out tasks never execute.
- Approved task executes once with a single-use SHA-256 argument-bound token.
- Replayed approval token is rejected (`APPROVAL_REPLAYED`).
- Existing `scripts/runSwarmTests.ts` (`9/9`) and `apps/desktop` shortcut tests (`3/3`) remain green.
