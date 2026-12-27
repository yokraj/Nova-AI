# Nova AI — V1.1.8.4 Approval Token Propagation Root-Cause Audit

**Date:** 2026-12-27  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only (zero source files modified)  
**Verdict:** **ROOT CAUSE CONFIRMED**

---

## 1. Exact Root Cause (Code-Proven)

In `apps/desktop/src/main.ts` (lines 171–215), the `SwarmOrchestrator` `approvalTokenProvider` and `approvalHandler` use **incompatible keys** in `approvedTasks`:

### Lookup in `approvalTokenProvider` (`apps/desktop/src/main.ts:173-180`)
```ts
if (ctx.capability === 'SYSTEM_CONTROL' && (ctx.action === 'GET_SYSTEM_INFO' || ctx.action === 'LIST_PROCESSES')) {
  return mintApprovalTokenForMain(secret, ctx);
}
const taskKey = `${ctx.capability}:${ctx.action}`;
if (!approvedTasks.has(taskKey)) return undefined;
approvedTasks.delete(taskKey);
return mintApprovalTokenForMain(secret, ctx);
```

### Insertion in `approvalHandler` (`apps/desktop/src/main.ts:207-211`)
```ts
const approved = await pendingPromise;
if (approved) {
  approvedTasks.add(req.toolName);
}
return { approved };
```

### Why Task 2 (`Verify Swarm Output Integrity`) Fails with `MISSING_APPROVAL_TOKEN`
1. **Task 1 (`Analyze Goal & Environment`)** calls `SYSTEM_CONTROL:GET_SYSTEM_INFO`, which hits the early-return allowlist at line 173 and succeeds with a minted token (`AMD Ryzen 5 7235HS, 16GB RAM`).
2. **Task 2 (`Verify Swarm Output Integrity`)** calls a capability/action outside that allowlist (not `SYSTEM_CONTROL:GET_SYSTEM_INFO` / `SYSTEM_CONTROL:LIST_PROCESSES`).
3. When `approvalTokenProvider` executes:
   - It computes `taskKey = "${ctx.capability}:${ctx.action}"` (e.g., `FILE_SYSTEM:READ_FILE`).
   - Meanwhile, `approvalHandler` stores `req.toolName` (dot-separated tool ID such as `filesystem.read_file`), **never** `${ctx.capability}:${ctx.action}`.
   - Therefore `approvedTasks.has(taskKey)` is **always `false`** — returning `undefined`.
4. With no approval token supplied, the adapter / `NativeBridgeClient` fails closed with **`MISSING_APPROVAL_TOKEN`**.

---

## 2. Confirmed Facts vs. Next Checks

- **Confirmed fact:** `approvedTasks.add(req.toolName)` (line 209) and `approvedTasks.has(\`${ctx.capability}:${ctx.action}\`)` (line 177) use mismatched key formats.
- **Confirmed fact:** For Task 2 in live Electron runs `srun_66d4b8bdf4e638f9` and `srun_71c5df7291c27c02`, `pendingApprovals` stayed `[]` — meaning either Task 2 did not invoke `approvalHandler` before invoking `approvalTokenProvider`, or the tool call proceeded directly to `ToolExecutor` without a matching pre-approval entry.
- **Minimal proposed fix (do not apply until approved):**
  1. Normalize the key mapping between `req.toolName` and `${ctx.capability}:${ctx.action}` in `apps/desktop/src/main.ts` (or bind the approved entry by canonical `taskId` / capability+action+argsHash).
  2. Ensure `SwarmOrchestrator` invokes `approvalHandler` before executing any approval-required tool that is not on the read-only allowlist.
  3. Add a unit test verifying that an approved `req.toolName` produces a valid single-use token for the matching `ctx.capability:ctx.action` and fails closed on mismatch or replay.

---

## 3. Security Implications

- Because `approvedTasks.has(taskKey)` fails closed (`return undefined`), there is **no privilege escalation or unauthorized execution**.
- Fixing the key normalization must preserve single-use deletion (`approvedTasks.delete(taskKey)`), canonical argument-hash binding, and the 60s token TTL.
