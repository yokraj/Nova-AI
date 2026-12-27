# Nova AI — V1.1.8.6 Permission Policy Alignment Audit

**Date:** 2026-12-27  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only (zero source files modified)  
**Verdict:** **PASS** *(both policy layers fully traced; exact root cause confirmed)*

---

## 1. Complete Permission Matrix

| Tool Name | Capability : Action | Nature | `ToolPermissionGuard` (`riskLevel` omitted in Swarm) | `approvalHandler` Invoked? | `main.ts` Allowlist (`line 173`) | `NativeBridgeServer` Requires Token? | Currently Executable in Electron? |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `system.get_info` | `SYSTEM_CONTROL:GET_SYSTEM_INFO` | Read-only | `requiresApproval: false` (defaults `LOW`) | **No** | **Yes** | **Yes** | **YES** (verified live: `AMD Ryzen 5 7235HS, 16GB RAM`) |
| `system.process_list` | `SYSTEM_CONTROL:LIST_PROCESSES` | Read-only | `requiresApproval: false` (defaults `LOW`) | **No** | **Yes** | **Yes** | **YES** (allowlisted in `main.ts:173`) |
| `filesystem.read_file` | `FILE_SYSTEM:READ_FILE` | Read-only | `requiresApproval: false` (defaults `LOW`) | **No** | **No** | **Yes** | **NO** (`MISSING_APPROVAL_TOKEN`) |
| `filesystem.create_directory` | `FILE_SYSTEM:CREATE_DIRECTORY` | State-changing | `requiresApproval: false` (defaults `LOW`) | **No** | **No** | **Yes** | **NO** (`MISSING_APPROVAL_TOKEN`) |
| `filesystem.create_file` | `FILE_SYSTEM:CREATE_FILE` | State-changing | `requiresApproval: false` (defaults `LOW`) | **No** | **No** | **Yes** | **NO** (`MISSING_APPROVAL_TOKEN`) |
| `filesystem.write_file` | `FILE_SYSTEM:WRITE_FILE` | State-changing | `requiresApproval: false` (defaults `LOW`) | **No** | **No** | **Yes** | **NO** (`MISSING_APPROVAL_TOKEN`) |

---

## 2. Confirmed Root Cause (Code-Proven)

Two policy mismatches combine to block every filesystem Swarm task:

1. **`SwarmOrchestrator` omits `riskLevel` (`apps/frontend/src/features/swarm/runtime/swarmOrchestrator.ts:154-158`):**
   ```ts
   const perm = this.permissionGuard.evaluateToolPermission({
     callId: `call-${t.taskId}`,
     toolName: t.toolName,
     arguments: t.toolArguments || {},
   });
   ```
   Because `ToolPermissionGuard.evaluateToolPermission()` (`apps/frontend/src/features/ai-runtime/security/toolPermissionGuard.ts:14`) defaults missing `riskLevel` to `'LOW'`, **`perm.requiresApproval` is always `false`** for all Swarm tools (unless the tool name matches `elevatedTools`). Thus `approvalHandler` is **never invoked** for `filesystem.create_directory`, `filesystem.create_file`, or `filesystem.write_file`.

2. **Electron `main.ts` allowlist omits `FILE_SYSTEM:READ_FILE` (`apps/desktop/src/main.ts:173`):**
   Only `SYSTEM_CONTROL:GET_SYSTEM_INFO` and `SYSTEM_CONTROL:LIST_PROCESSES` receive a token automatically without interactive approval; `FILE_SYSTEM:READ_FILE` fails closed with `MISSING_APPROVAL_TOKEN`.

---

## 3. Recommended Consistent Policy (Minimal Fix)

1. **In `SwarmOrchestrator` (`swarmOrchestrator.ts:154`):** Derive and pass the canonical `riskLevel` for each tool before calling `permissionGuard.evaluateToolPermission(...)`:
   - `HIGH` (requires interactive approval): `filesystem.create_directory`, `filesystem.create_file`, `filesystem.write_file`
   - `LOW` (read-only): `system.get_info`, `system.process_list`, `filesystem.read_file`
2. **In `apps/desktop/src/main.ts:173`:** Either:
   - Keep `FILE_SYSTEM:READ_FILE` in the read-only non-interactive allowlist (matching `GET_SYSTEM_INFO` / `LIST_PROCESSES`), **OR**
   - Classify `filesystem.read_file` as `HIGH` in `SwarmOrchestrator` so it triggers the interactive approval dialog.
3. **Preserve all security invariants:** `NativeBridgeServer` continues to require valid HMAC-signed, single-use, SHA-256 argument-bound approval tokens for every operation.

---

## 4. Minimal Files for Future Fix

- `apps/frontend/src/features/swarm/runtime/swarmOrchestrator.ts` (pass `riskLevel` into `evaluateToolPermission`)
- `apps/desktop/src/main.ts` (align read-only policy for `FILE_SYSTEM:READ_FILE` if desired)
- Unit tests covering both read-only allowed and state-changing approval-required decisions.
