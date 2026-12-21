# Nova AI — Phase 0.2 Security Gap & Execution Architecture Remediation Report

**Repository:** `C:\Projects\Nova-AI`  
**Audit Baseline:** Independent Phase 0.1 Security Audit (15 findings across workflow auth, command execution, application launching, filesystem canonicalization, approval token lifecycles, mission approvals, Windows compatibility, legacy execution paths, and runtime configuration)  
**Verification Scope:** **Code Implemented & Statically Inspected Only** — No tests, builds, linters, Git commands, or service startups were executed per Phase 0.2 restrictions. Runtime execution under active Windows Defender & Smart App Control remains **Pending Runtime Verification**.

---

## 1. Executive Summary

Phase 0.2 addresses all 15 security and execution-architecture gaps identified in the Phase 0.1 audit across 10 scope areas while preserving Windows Defender and Smart App Control protections:

- **Implemented in Code:** FastAPI `/workflows` RBAC protection, `/voice/sapi/voices` and `/voice/tts/voices` authentication, strict `ApplicationLauncher` and `ExecutableRegistry` allowlists, non-shell (`shell=False`) `CodeExecutor` with command/arg validation and `ServerApprovalManager` gating, multi-level ancestor `realpathSync` + header-only/TTL-rotated Native Bridge token enforcement, single-use consumed-token clearing & pending approval issuance in `DynamicToolEngine` and `AgentExecutionEngine`, unified `ServerApprovalManager`-backed mission approvals (boolean bypass removed), pure Python `ctypes` Win32 automation helpers (`Win32ApiWrapper` + `UnifiedToolRegistry` fallback) avoiding PowerShell `Add-Type` temp `.dll` compilation under Smart App Control, legacy bypass hardening (`TerminalController`, `SafeCodeValidator.execute_safely`, `UniversalDesktopAutomationEngine`, `AIGateway`, `WindowsFileSystemAdapter` virtual storage removal, `ExecutionOrchestrator` central-boundary guard), `LocalSTTEngine` non-blocking `asyncio.to_thread`, and `.env` `DEBUG=False` / `HOST=127.0.0.1`.
- **Statically Verified:** Targeted `rg` sweeps confirm `shell=True` was removed from `CodeExecutor` and disabled in `TerminalController`, `exec(...)` was removed from `NativeBridgeServer` in favor of `execFile`, `virtualStorage` was removed from `WindowsFileSystemAdapter`, and boolean `approved: bool` mission bypass was removed from `missions_router.py`.
- **Runtime Verified:** **None (Pending)** — live FastAPI + Native Bridge + Smart App Control runtime verification is explicitly required before entering Phase 1.

---

## 2. Phase 0.1 Findings Remediation Matrix

| ID | Severity | Phase 0.1 Finding | Status | Exact Remediation |
| :--- | :--- | :--- | :--- | :--- |
| **F-01** | **Critical** | `CodeExecutor.execute_command` used `shell=True` for non-destructive commands (`apps/backend/app/ai/coding/code_executor.py`) | **Fixed (Code & Static)** | Removed `shell=True` completely. Added `_resolve_workspace_cwd` and `_parse_and_validate_command` using `shlex.split`, metacharacter rejection (`&&`, `\|\|`, `;`, `\|`, `>`, `<`, `` ` ``, `$()`), strict prohibition of shells/PowerShell/interpreters (`cmd`, `powershell`, `pwsh`, `bash`, `sh`, `python`, `node`, etc.), strict read-only safe allowlist (`git` read-only, `pytest`, `mypy`, `ruff check`, `eslint`, `tsc --noEmit`, `vitest run`, `jest`, `npm`/`pnpm` test/lint/typecheck), and mandatory `ServerApprovalManager` consumption for mutating operations. |
| **F-02** | **Critical** | Unauthenticated `/workflows` router (`create`, `execute`, `status`, `history`, `cancel`) (`apps/backend/app/automation/api.py`) | **Fixed (Code & Static)** | Added `Depends(PermissionChecker("platform:write"))` to `create_workflow`, `execute_workflow`, `cancel_workflow`, and `Depends(PermissionChecker("platform:read"))` to `get_workflow_status` and `get_workflow_history`. |
| **F-03** | **High** | `ApplicationLauncher` fell back on Bridge `DENIED`/`UNSUPPORTED_CAPABILITY`, resolved arbitrary paths via `shutil.which`/`System32`, and used `startswith` prefix matching (`application_launcher.py`) | **Fixed (Code & Static)** | Added strict allowlist (`KNOWN_EXECUTABLES`, `EXE_ALIAS_MAP`, `TRUSTED_INSTALL_PREFIXES`) via `_resolve_allowlist_key` and `_is_trusted_executable_path`, removing open `shutil.which`/`os.path.exists`/`System32` fallback. Restricted Bridge fallback strictly to `NATIVE_BRIDGE_OFFLINE` / `EXECUTION_TIMEOUT` / transport errors (never `DENIED` or `UNSUPPORTED_CAPABILITY`/`OPERATION_RESTRICTED`). Removed `p_name.startswith(f"{clean}.")` from `find_process()`. Aligned `ExecutableRegistry.resolveExecutableAsync` (`executableRegistry.ts`) so Start Menu discovery only enriches `.exe` paths for already-allowlisted trusted apps. |
| **F-04** | **High** | `NativeBridgeServer.resolveCanonicalWorkspacePath` only resolved leaf or immediate parent (`nativeBridgeServer.ts`) | **Fixed (Code & Static)** | Rewrote `resolveCanonicalWorkspacePath` to reject null bytes and `..` segments, walk up ancestors to the nearest existing directory/file, call `fs.realpathSync(cursor)`, reconstruct missing tail segments, and enforce case-insensitive Windows workspace containment (`process.platform === 'win32'`). Hardened `PathSecurity.isSafePath` (`pathSecurity.ts`) to reject bare `..` segments before normalization. |
| **F-05** | **High** | `AgentExecutionEngine.execute_plan` did not generate `PendingApprovalRecord`s, return `approval_id`s, or prevent multi-step token reuse (`agent_execution_engine.py`) | **Fixed (Code & Static)** | Added pre-flight `determine_action_permission` + `approval_manager.verify_approval(...)` per step. When missing/invalid, calls `approval_manager.create_pending_approval(...)`, sets step to `BLOCKED`, records `approval_id` in `step_results`, `approval_ids`, `pending_approvals`, and `AgentExecutionReport`, and halts. Immediately clears `approval_token = None` after sensitive execution attempt so consumed tokens cannot be reused across steps. |
| **F-06** | **High** | `DynamicToolEngine.execute_tool_loop` retained scalar `approval_token` across subsequent sensitive calls, triggering replay errors instead of new pending approvals (`dynamic_tool_engine.py`) | **Fixed (Code & Static)** | Added `finally:` block after `UnifiedToolRegistry.execute_tool` to clear `approval_token = None` whenever `perm_level in (SENSITIVE, RESTRICTED)`, preserving single-use replay protection while letting subsequent sensitive tool calls generate fresh `PendingApprovalRecord`s. |
| **F-07** | **High** | Separate boolean-based approval (`ApprovalActionSchema(approved: bool)`) in `/missions/{id}/approval` independently set `mission.status = "EXECUTING"` (`missions_router.py`) | **Fixed (Code & Static)** | Removed `approved: bool` from `ApprovalActionSchema`; replaced with `decision: Literal["APPROVE"\|"REJECT"]` + mandatory `approvalId`. Integrated directly with `approval_manager.approve(...)` / `approval_manager.reject(...)` with user ownership and admin checks. Mission status updates no longer authorize tool execution (`missionApiService.ts` and `dashboardApiService.ts` updated to match). |
| **F-08** | **High** | Unauthenticated `TerminalController`, `UniversalDesktopAutomationEngine`, `AIGateway`, `SafeCodeValidator.execute_safely`, plus silent `virtualStorage` fallback & frontend bypass runtimes | **Partially Fixed / Hardened (Code)** | Disabled shell execution (`shell=True` / fake success) in both `ai/automation/terminal_controller.py` and `ai/desktop_automation/terminal_controller.py`, and arbitrary `python -c` in `SafeCodeValidator.execute_safely` (`deterministic_tools.py`). Disabled `run_terminal_command` and `configure_setting` in `UniversalDesktopAutomationEngine` (`engine.py`) and `AIGateway` (`ai_gateway.py`), and replaced `is_approved` boolean in `engine.file_operation` with `ServerApprovalManager`-bound `enforce_security_check`. Removed `virtualStorage` fallback from `WindowsFileSystemAdapter` (`windowsFileSystemAdapter.ts`). Added `serverApprovalToken` central-boundary gate to `ExecutionOrchestrator` (`executionOrchestrator.ts`) blocking direct client-side OS/filesystem bypasses by secondary frontend runtimes (`SkillManager`, `BackgroundRuntime`, `AgentRuntime`, `SwarmOrchestrator`). |
| **F-09** | **Medium** | `NativeBridgeServer` accepted body `authorization.sessionToken`, had no token TTL/rotation, and Python `HTTPError` fell into `URLError` offline fallback (`nativeBridgeServer.ts`, `native_bridge_client.py`) | **Fixed (Code & Static)** | Enforced header-only (`X-Nova-Bridge-Token` / `Authorization: Bearer`) verification in `NativeBridgeServer`, stripped `sessionToken` from JSON request bodies in both `native_bridge_client.py` and `nativeBridgeClient.ts`, added 4-hour token TTL + hourly ephemeral secret rotation (`expiresAt` in `bridge_session.json`) validated by `native_bridge_client.py`, and handled `urllib.error.HTTPError` before `URLError` so 401/403 responses return `DENIED` instead of triggering offline fallback. |
| **F-10** | **Medium** | `NativeBridgeServer` used shell-wrapped `exec('tasklist')` and `exec('rundll32.exe ...')` (`nativeBridgeServer.ts`) | **Fixed (Code & Static)** | Replaced `exec(...)` with `execFile('tasklist.exe', ...)` and `execFile('rundll32.exe', ['user32.dll,LockWorkStation'])`; removed `exec` import. |
| **F-11** | **Medium** | `LocalSTTEngine.transcribe()` called blocking `subprocess.run(...)` inside `async def` (`stt_engine.py`) | **Fixed (Code & Static)** | Wrapped `subprocess.run` in `await asyncio.to_thread(...)`. |
| **F-12** | **Medium** | `GET /voice/sapi/voices` and `GET /voice/tts/voices` lacked `require_voice_chat` auth (`voice_router.py`) | **Fixed (Code & Static)** | Added `dependencies=[require_voice_chat]` to both endpoints. |
| **F-13** | **Medium** | `apps/backend/.env` set `DEBUG=True` and `HOST=0.0.0.0` enabling unauthenticated local claims & LAN exposure | **Fixed (Code & Static)** | Updated `apps/backend/.env` to `DEBUG=False` and `HOST=127.0.0.1` (matching `config.py` defaults). |
| **F-14** | **Low / Compat** | PowerShell `Add-Type -MemberDefinition` temporary `.dll` compilation risk under active Smart App Control (`VerifiedAndReputablePolicyState = 1`) | **Mitigated (Code)** | Extended `Win32ApiWrapper` (`win32_api_wrapper.py`) with pure `ctypes` (`user32`, `kernel32`, `gdi32`) implementations of `list_visible_windows`, `focus_window_by_name`, `close_window_by_name` (`WM_CLOSE` with protected-process checks), `keyboard_type` (`SendInput` `KEYEVENTF_UNICODE`), `keyboard_press`, `keyboard_combination`, `mouse_move`, `mouse_click`, and `capture_screenshot_png` (`BitBlt` + stdlib PNG). Wired `UnifiedToolRegistry` (`_ensure_bridge_or_ctypes`) to execute desktop control natively via signed Python `ctypes` when Bridge is offline or fails with `Add-Type` / transport errors (without falling back on `DENIED`), while preserving `WindowsNativeHelper` pending runtime test under SAC. |
| **F-15** | **Low** | Legacy UI component `SecurityApprovalBanner.tsx` holds local mock approval state (`MOCK_SECURITY_REQUESTS`) | **Documented / Outstanding (Non-Privileged UI)** | Operates solely on React UI state with zero execution side effects; not wired to any tool/API execution. Recommend connecting to `/api/v1/inference/approvals` or removing mock banner in Phase 1. |

---

## 3. Files Modified

### Backend (`apps/backend`)
1. `apps/backend/app/automation/api.py` — Added `PermissionChecker("platform:read")` and `PermissionChecker("platform:write")` dependencies to all 5 `/workflows` endpoints.
2. `apps/backend/app/api/v1/voice_router.py` — Added `require_voice_chat` dependency to `/voice/sapi/voices` and `/voice/tts/voices`.
3. `apps/backend/app/api/v1/missions_router.py` — Removed boolean `approved: bool`; enforced `ApprovalActionSchema(decision, approvalId, reason)` integrated with `approval_manager.approve` / `reject`.
4. `apps/backend/app/ai/desktop_automation/application_launcher.py` — Strict allowlist (`KNOWN_EXECUTABLES`, `EXE_ALIAS_MAP`, `TRUSTED_INSTALL_PREFIXES`), removed arbitrary `which`/path/`System32` fallback, stopped fallback after bridge `DENIED`/`UNSUPPORTED_CAPABILITY`, removed process-name `startswith` matching.
5. `apps/backend/app/ai/coding/code_executor.py` — Removed `shell=True`, added `shlex.split` + metacharacter/shell/interpreter prohibition + read-only vs. approval-gated allowlists + workspace `cwd` containment.
6. `apps/backend/app/intelligence/dynamic_tool_engine.py` — Cleared `approval_token = None` after sensitive execution attempt so multi-tool loops issue new pending approvals.
7. `apps/backend/app/intelligence/agent_execution_engine.py` — Added pre-flight `ServerApprovalManager` validation, `PendingApprovalRecord` creation, `approval_ids`/`pending_approvals` on `AgentExecutionReport`, and per-step token clearing.
8. `apps/backend/app/ai/desktop_automation/native_bridge_client.py` — Validated session `expiresAt`, removed body `sessionToken` duplication, and handled `HTTPError` before `URLError`.
9. `apps/backend/app/ai/desktop_automation/win32_api_wrapper.py` — Added pure `ctypes` native Windows window focus/close, `SendInput` keyboard/mouse, and GDI PNG screen capture (zero `Add-Type`).
10. `apps/backend/app/intelligence/unified_tool_registry.py` — Added `import sys` and `_ensure_bridge_or_ctypes` / `_should_fallback_to_ctypes` wiring signed Python `ctypes` automation fallback while failing closed on `DENIED`.
11. `apps/backend/app/ai/automation/terminal_controller.py` — Disabled legacy `launch_terminal` (`shell=True`) and `execute_command` (`shell=True`).
12. `apps/backend/app/ai/desktop_automation/terminal_controller.py` — Disabled legacy fake-success `execute_command` (`PermissionError`).
13. `apps/backend/app/ai/desktop_automation/engine.py` — Disabled `run_terminal_command` and `configure_setting`; replaced `file_operation` `is_approved` boolean with `approval_token`/`user_id` check via `SecurityEngine`.
14. `apps/backend/app/ai/gateway/ai_gateway.py` — Disabled legacy `run_terminal_command` and `configure_setting` pass-throughs; stripped `is_approved` in `file_operation`.
15. `apps/backend/app/intelligence/deterministic_tools.py` — Disabled `subprocess.run([sys.executable, "-c", ...])` in `SafeCodeValidator.execute_safely`.
16. `apps/backend/app/ai/voice/stt_engine.py` — Moved blocking `subprocess.run` fallback in `transcribe()` onto `await asyncio.to_thread(...)`.
17. `apps/backend/.env` — Changed `DEBUG=True` -> `DEBUG=False` and `HOST=0.0.0.0` -> `HOST=127.0.0.1`.

### Frontend (`apps/frontend`)
18. `apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts` — Header-only token enforcement, 4h token TTL & hourly ephemeral secret rotation, `expiresAt` in `bridge_session.json`, multi-level ancestor `realpathSync` + case-insensitive Windows workspace containment, and `exec` -> `execFile`.
19. `apps/frontend/src/features/native-bridge/security/executableRegistry.ts` — Expanded allowlist (`EXPLORER`, `MSEDGE`) and restricted `resolveExecutableAsync` to only enrich already-allowlisted `.exe` targets.
20. `apps/frontend/src/features/native-bridge/client/nativeBridgeClient.ts` — Stripped `sessionToken` from body; sent `Authorization: Bearer` + `X-Nova-Bridge-Token` headers.
21. `apps/frontend/src/features/file-system/security/pathSecurity.ts` — Explicitly rejected bare `..` path traversal segments.
22. `apps/frontend/src/features/file-system/adapters/windowsFileSystemAdapter.ts` — Removed `virtualStorage` in-memory fallback so Native Bridge denial/unavailability fails closed honestly.
23. `apps/frontend/src/features/execution-runtime/types/executionContext.ts` — Added `serverApprovalToken?: string`.
24. `apps/frontend/src/features/execution-runtime/orchestrator/executionOrchestrator.ts` — Blocked direct client-side privileged capabilities (`FILE_SYSTEM`, `APPLICATION_CONTROL`, `SYSTEM_CONTROL`, `COMPUTER_CONTROL`, `BROWSER_CONTROL`) lacking `serverApprovalToken`.
25. `apps/frontend/src/services/api/missionApiService.ts` — Updated `respondApproval` to send `{ approvalId, decision, reason }`.
26. `apps/frontend/src/services/api/dashboardApiService.ts` — Updated `approveMission` to send `{ decision: 'APPROVE', approvalId, reason }`.

---

## 4. Windows Compatibility Assessment

- **Windows Security Posture Preserved:** Smart App Control (`VerifiedAndReputablePolicyState = 1`) and Microsoft Defender (`RealTimeProtectionEnabled = True`, `BehaviorMonitorEnabled = True`, `IsTamperProtected = True`) were **not** modified or bypassed, and no Defender folder exclusions were added.
- **Add-Type Risk Assessment:** `WindowsNativeHelper` (`windowsNativeHelper.ts`) still invokes `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass` with scripts containing `Add-Type -MemberDefinition` P/Invoke signatures. Because PowerShell 5.1 `Add-Type` compiles an unsigned temporary `.dll` via `csc.exe` in `%TEMP%`, Smart App Control in Enforcing mode may block compilation/loading of that temporary binary at runtime.
- **Smart App Control-Safe Alternative Implemented:** `Win32ApiWrapper` (`win32_api_wrapper.py`) now provides direct in-process `ctypes` bindings against signed Windows system DLLs (`user32.dll`, `kernel32.dll`, `gdi32.dll`) for window listing/focus/close, `SendInput` keyboard typing/shortcuts, mouse movement/clicks/scroll, and GDI PNG screen capture, wired into `UnifiedToolRegistry` when Native Bridge is offline or encounters `Add-Type` failures.
- **Pending Compatibility Item:** Determine during live runtime testing whether `WindowsNativeHelper`'s `Add-Type` paths pass or are blocked by Smart App Control on this host; if blocked, either retire `Add-Type` from `WindowsNativeHelper` (routing desktop actions exclusively through Python `ctypes` / an Authenticode-signed native host) or delegate Bridge desktop actions to a signed helper without PowerShell runtime compilation.

---

## 5. Remaining Findings & Technical Debt (Honest Scope)

1. **Secondary Frontend UI / Mock Stubs Not Executing OS Actions:**
   - `SecurityApprovalBanner.tsx` contains UI-only mock `MOCK_SECURITY_REQUESTS` state (`approved: boolean` local handler) with no backend or bridge execution path.
   - `apps/frontend/src/features/skills/runtime/skillManager.ts`, `backgroundRuntime.ts`, `swarmOrchestrator.ts`, `swarmReplayEngine.ts`, and `missionRecoveryManager.ts` remain legacy client-side abstractions; OS/filesystem calls routed through `ExecutionOrchestrator` now fail closed without `serverApprovalToken`, though legacy unit tests written for `ExecutionOrchestrator` will need updating or explicit `serverApprovalToken` mocks.
2. **Other Synchronous Subprocess Calls Outside Core Security Boundary:**
   - `apps/backend/app/api/v1/voice_router.py` lines ~345, ~416, ~462 (`subprocess.run` inside helper functions) and `tts_engine.py` were outside the modified STT block and use SAPI/PowerShell TTS helpers; verify async wrapping if invoked on event loop paths.
   - `apps/backend/app/ai/desktop_automation/engine.py` still contains auxiliary adapters (`browser_controller`, `office_controller`, `file_manager`) used only if someone instantiates `UniversalDesktopAutomationEngine` directly instead of `UnifiedToolRegistry`.
3. **Authentication Under `DEBUG=False`:**
   - With `apps/backend/.env` updated to `DEBUG=False`, local dev requests on `127.0.0.1` will now strictly require valid Bearer JWT credentials (`get_current_user_claims`), closing unauthenticated loopback impersonation; frontend sign-in/dev token acquisition must therefore be exercised during runtime verification.

---

## 6. Pending Runtime Verification Checklist (Required Before Phase 1)

None of the following have been executed yet (prohibited under Phase 0.2 restrictions):

1. **Static & Build Tooling:** Run `pytest apps/backend/tests`, TypeScript check (`tsc --noEmit`), and Vite production build (`pnpm build`).
2. **End-to-End FastAPI Security Checks:**
   - Verify unauthenticated calls to `POST /workflows/`, `GET /voice/sapi/voices`, and `GET /voice/tts/voices` return `401 Unauthorized` under `DEBUG=False`.
   - Verify `POST /missions/{id}/approval` rejects boolean `{ approved: true }` payloads with `422` and validates ownership via `ServerApprovalManager`.
3. **Multi-Step Agent & Dynamic Tool Approval Replay Tests:**
   - Execute a multi-step plan/tool loop with 2 sensitive tools; confirm step 1 issues `approval_id`, consuming the token on step 1 clears it so step 2 generates a second `PendingApprovalRecord` rather than failing on replay or reusing token 1.
4. **ApplicationLauncher & CodeExecutor Verification:**
   - Confirm `CodeExecutor.execute_command` rejects `cmd`, `powershell`, `python`, `&&`, `;`, `>` and executes `git status` without `shell=True`; verify `ApplicationLauncher` rejects non-allowlisted executables and never falls back after Bridge `DENIED`.
5. **Windows Security & Smart App Control Verification:**
   - Test both `NativeBridgeServer` (`windowsNativeHelper.ts` `Add-Type`) and Python `ctypes` `Win32ApiWrapper` live under active Defender and Smart App Control; inspect Protection History and Code Integrity logs to confirm zero blocks and zero Smart App Control temp-DLL failures.
   - Verify `NativeBridgeServer` rejects body-only tokens (`401`), enforces 4h token expiration, rotates ephemeral session files, and blocks multi-level symlink/junction workspace escapes (`realpathSync`).
