# Nova AI — Native Bridge Session Propagation Design Audit

**Date:** 2026-12-27  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only (0 files modified, moved, or deleted)  
**FINAL VERDICT:** **IMPLEMENTATION READY**

---

## 1. Existing Session Lifecycle & Token Acquisition API

- **Token Issuer:** `NativeBridgeServer.getSessionSecret()` (already used by `apps/frontend/src/features/native-bridge/tests/approvalTokenVerification.test.ts:54` and `apps/frontend/src/features/native-bridge/tests/realSmokeTest.ts:42`).
- **Client Enforcement:** `NativeBridgeClient.executeNative()` (`apps/frontend/src/features/native-bridge/client/nativeBridgeClient.ts:35–65`) validates `request.authorization?.sessionToken` (fails closed with `status: 'DENIED'`, `errorReason: 'MISSING_BRIDGE_SESSION'` if empty), strips `sessionToken` from the JSON body, and forwards it via `Authorization: Bearer <token>` and `X-Nova-Bridge-Token: <token>`.
- **Current Gap:** `ExecutionRequest` (`apps/frontend/src/features/execution-runtime/types/executionRequest.ts:1–14`) does not carry a `sessionToken` field, and `WindowsSystemAdapter.execute()` (`windowsSystemAdapter.ts:49`) hardcodes `sessionToken: ''`.

---

## 2. Recommended Minimal Propagation Architecture

1. **Extend `ExecutionRequest`** with an optional `sessionToken?: string` field (or pass it inside an execution context object — never persisted to logs or JSON payloads).
2. **Update `WindowsSystemAdapter.execute()`** to forward `request.sessionToken ?? ''` (preserving `NativeBridgeClient`'s fail-closed rejection when empty/missing).
3. **Update `ToolExecutor`** to accept an optional `sessionTokenProvider?: () => string | undefined` (constructor param or per-call option) and attach the token to `ExecutionRequest` for `system.*`, `filesystem.*`, and `application.*` calls.
4. **Update `SwarmOrchestrator`** to accept the optional `sessionTokenProvider` and pass it into `ToolExecutor`, and **fail fast** (do not retry) when `toolRes.errorReason === 'MISSING_BRIDGE_SESSION'` or `DENIED`.
5. **Update `apps/frontend/scripts/runSwarmTests.ts`** to pass `() => server.getSessionSecret()` into `new SwarmOrchestrator(...)` after `server.start(3001)`.

---

## 3. Files & Interfaces to Modify

- `apps/frontend/src/features/execution-runtime/types/executionRequest.ts` (`sessionToken?: string`)
- `apps/frontend/src/features/execution-runtime/adapters/windowsSystemAdapter.ts` (remove hardcoded `''`, use `request.sessionToken || ''`)
- `apps/frontend/src/features/ai-runtime/tool-router/toolExecutor.ts` (optional `sessionTokenProvider`)
- `apps/frontend/src/features/swarm/runtime/swarmOrchestrator.ts` (forward `sessionTokenProvider`; non-retryable `MISSING_BRIDGE_SESSION`)
- `apps/frontend/scripts/runSwarmTests.ts` (pass `() => server.getSessionSecret()`)

---

## 4. Test Strategy & Security Verification

- **Authenticated Execution:** Run `scripts/runSwarmTests.ts` with `() => server.getSessionSecret()` and verify `9/9` pass (including `data/swarm_workspace/` creation, write, and read).
- **Unauthenticated Execution:** Confirm calling `SwarmOrchestrator.executeSwarmGoal(...)` without a session provider fails fast with `MISSING_BRIDGE_SESSION` (zero retry loop, zero bypass).
- **TypeScript:** Run `node ./node_modules/typescript/bin/tsc --noEmit` in `apps/frontend`.
- **No Hardcoded Tokens:** Confirm zero literal dev tokens (`'dev'`, `'tok'`, etc.) are added to production code.
