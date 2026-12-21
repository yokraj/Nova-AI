# Nova AI — Phase 0.5C Independent Read-Only Security Audit

**Repository:** `C:\Projects\Nova-AI`  
**Audit Type:** Independent Read-Only Static Verification of Phase 0.5B Remediation & Cross-Cutting Codebase Scan  
**Audit Date:** 2026-12-21  
**Baseline Reviewed:** `docs/audits/PHASE_0_5B_SECURITY_REMEDIATION_REPORT.md` vs. actual repository source code  

---

## 1. Executive Verdict

- **Audit Decision:** **FAIL**
- **Phase 0 Runtime Readiness:** **NO-GO** (Security remediation is still required before controlled Windows 11 runtime verification.)
- **Phase 0 Completion Status:** **NOT COMPLETE.** Even for items classified as `FIXED` under static inspection, no runtime execution has been verified yet (`RUNTIME UNVERIFIED`). Phase 0 cannot be declared complete until all `CRITICAL`/`HIGH`/`MEDIUM` findings below are fixed, independently re-audited, and separately authorized controlled Windows 11 runtime verification succeeds.

### Summary of Decision Basis
While Phase 0.5B genuinely closed several Phase 0.5A flaws in static source (such as `Win32ApiWrapper` `BitBlt`/`GetDIBits` failure checks, `ExecutableRegistry` anchored directory prefix validation, `NativeBridgeServer.isPidAlive` `EPERM` handling, `AutomationRuntime` `launch` token de-duplication, and making `GET /missions/{id}/approval` read-only), independent source inspection found:
1. **1 Critical** newly discovered RCE surface (`eval()` without stripped `__builtins__` in `BranchingEngine.select_branch`).
2. **6 High** severity defects across unresolved Phase 0.5B gaps, broken token handoffs (`REGRESSION`), missing mission ownership checks, ripgrep `--pre` flag injection, un-gated `BlenderApplicationAdapter`/`save_file` paths, `PermissionManager` token-verification bypass when `tool_name is None`, and remaining `powershell.exe` + `Add-Type` usage in the primary `NativeBridgeServer` (`WindowsNativeHelper`).
3. **5 Medium** severity defects across `CodeExecutor` omitted file-writing/mutating flags, lower-level un-gated automation controllers, `FileManager` unfiltered workspace secret reads, and disconnected frontend approval token flows (`nova:approval-token-issued` with zero listeners and local-only `useConversation` approvals).

---

## 2. Scope and Restrictions Followed

This audit was conducted strictly **READ-ONLY** across `apps/backend/app` and `apps/frontend/src`:
- Zero source, test, or configuration files modified, created, renamed, or deleted (except creating this audit report at `docs/audits/PHASE_0_5C_INDEPENDENT_SECURITY_AUDIT.md`).
- Zero tests, builds, linters, or application processes executed or started/stopped.
- Zero Git commands executed; zero dependencies installed; zero Windows Security / Defender / Smart App Control settings inspected or changed.
- Every finding below is backed by direct source inspection and exact line numbers observed in the workspace.

---

## 3. Phase 0.5A Findings and Current Status

| Phase 0.5A Priority / Area | Phase 0.5B Claimed Status | Phase 0.5C Independent Verdict | Independent Evidence Summary |
| :--- | :--- | :--- | :--- |
| **P1: Plugin Security** | FIXED (Static) | **PARTIALLY FIXED** | `FilePlugin` now enforces `WorkspaceSecurityGuard` and `SecurityEngine` on `write_file`; fail-open `return True` removed from `PermissionManager`. **However**, `ExecutionManager.execute_capability` omits `tool_name`/`parameters` when calling `PermissionManager.verify_permissions` (causing `ServerApprovalManager` check to be skipped), forwards unstripped raw `parameters` to `ExecutionRequest`, `ApiRouter.route_request` drops `approval_token`/`user_id`, and `BrowserPlugin.open_url` suffers a cold-start token regression with `ChromeCDPBrowserProvider`. |
| **P2: `AutomationRuntime` Double-Consumption** | FIXED (Static) | **PARTIALLY FIXED / REGRESSION (arg mismatch risk)** | `AutomationRuntime.execute_automation` pre-flights `launch` with non-consuming `approval_manager.verify_approval` aligned with `ApplicationLauncher.launch`. Single-use consumption occurs once at `ApplicationLauncher.launch` -> `SecurityEngine`. **Remaining defect:** `apps/backend/app/ai/automation/application_launcher.py:31` wraps `arg_list = [args] if args else None`, corrupting `list`-typed `args` passed from `AIGateway.open_application`. |
| **P3: Unified Approval Architecture** | FIXED (Static) | **PARTIALLY FIXED** | `AIGateway` approval methods and `SafetyEngine` now route to `ServerApprovalManager`; `ApprovalQueue.resolve(..., approved=True)` raises `PermissionError`; `ai/execution/approval_handler.py` removes auto-grant on error. **However**, `MissionExecutor.run_plan` -> `ApprovalHandler.verify_approval` consumes the step token *before* `PluginExecutor.execute_step` runs (dropping `approval_token`/`user_id`), and `apps/backend/app/ai/workflow/approval_manager.py` + `WorkflowEngine` remain an un-unified in-memory approval island. |
| **P4: Mission Approval Lifecycle** | FIXED (Static) | **PARTIALLY FIXED (with REGRESSION)** | `GET /missions/{id}/approval` is now strictly read-only with deterministic `PENDING` ordering; `POST /approval/prepare`, `POST /approval`, and `POST /resume` are wired with `dashboardApiService.ts` and `useDashboardData.ts`. **Remaining defects:** `pause`/`cancel`/`delete`/`prepare`/`resume` (`else:` branch) lack owner checks; **admin approval causes `403` lockout on admin resume**; `MissionApprovalModel.status` is never transitioned from `APPROVED` to `CONSUMED`; `SecurityApprovalBanner.tsx` `nova:approval-token-issued` has zero listeners in `apps/frontend/src`. |
| **P5: `CodeExecutor` Output Restrictions** | FIXED (Static) | **PARTIALLY FIXED** | Separated and combined `OUTPUT_WRITING_FLAGS` (`--output`, `-o`, `-o<path>`, `--junitxml`, `--cov-report`, `--fix*`, etc.) validate destination paths inside workspace and require approval. **Remaining gaps:** several file-writing/mutating flags (`ruff check --add-noqa`, `mypy --*-report`, `eslint --cache-location`, `tsc --incremental`, `pytest --basetemp`, `pytest --pastebin`, `jest/vitest --coverage`) remain unflagged (`requires_approval=False`), and `npm test`/`pnpm test`/`npm run lint` run workspace scripts unapproved. |
| **P6: Subprocess Security** | FIXED (Static) | **PARTIALLY FIXED** | `RenderJobManager`, `SimulationJobManager`, `BlenderAdapter.find_blender_executable`, and `ChromeCDPBrowserProvider.find_chrome_executable` validate trusted Windows installation paths and require `ServerApprovalManager` before `subprocess.Popen`/`subprocess.run`; `capture_screenshot` is `SENSITIVE`. **Remaining gaps:** `BlenderAdapter.build_bpy_script` `save_file` interpolates uncontained `params["filepath"]`; `BlenderApplicationAdapter.execute` omits `approval_token`/`user_id`; `CodeContextManager._search_text` exposes `rg --pre` flag injection; `testing/utils.py` has raw un-gated `subprocess.run`. |
| **P7: Windows Reliability** | FIXED (Static) | **FIXED (Python & TS Checks) / NOT FIXED (Primary Node Bridge `Add-Type`) / RUNTIME UNVERIFIED** | `Win32ApiWrapper` checks `bitblt_ok` and `scanlines != height` with cleanup in `finally`; `NativeBridgeServer.isPidAlive` treats `EPERM` as alive; `ExecutableRegistry.resolveExecutableAsync` uses anchored `path.win32.resolve` prefixes. **Outstanding Windows Smart App Control gap:** `WindowsNativeHelper` (used by primary `NativeBridgeServer` `:3001`) still executes `powershell.exe -Command "Add-Type ..."` on every input/window call, and `voice_router.py` uses `powershell` + `Add-Type` on its SAPI fallback. |

---

## 4. Independent Phase 0.5B Verification (Areas A–G)

### Area A — Plugin Security
- **Verified Fixed (`Static`):**
  - `apps/backend/app/ai/plugins/sdk/context.py:8-16`: `PluginContext` carries `approval_token` and `user_id`.
  - `apps/backend/app/ai/plugins/builtins/file_plugin.py:25-107`: All operations (`read_file`, `write_file`, `list_directory`, `file_info`) resolve paths via `WorkspaceSecurityGuard.resolve_workspace_path`, block root overwrite (`L51`), and gate `write_file` through `SecurityEngine.enforce_security_check(..., require_approval=True)` (`L53-59`).
  - `apps/backend/app/ai/plugins/builtins/desktop_plugin.py:16-90`: Delegates to `DesktopController`, which enforces `SecurityEngine.enforce_security_check` on `launch_application`, `close_application`, `control_window`, `mouse_click`, `type_text`, and `copy_paste` (`apps/backend/app/ai/automation/desktop_controller.py:39-145`).
  - `apps/backend/app/ai/plugins/permission_manager.py:52-58`: `grant_permission` raises `PermissionDeniedError` for `is_dangerous(permission_type)`.
- **Verified Incomplete / Defective:**
  - `apps/backend/app/ai/plugins/execution_manager.py:56-88` & `permission_manager.py:20-50`: `ExecutionManager.execute_capability` strips `is_approved`/`approved` into `safe_params` (`L56-58`) and puts `safe_params` into `PluginContext` (`L69`), **but passes raw unstripped `parameters` into `ExecutionRequest` (`L84`)** and calls `self.permissions.verify_permissions(...)` **without `tool_name` or `parameters` (`L59-65`)**. Because `PermissionManager.verify_permissions` checks `if tool_name is not None:` (`permission_manager.py:38`), any non-empty string passes `PermissionManager` unverified against `ServerApprovalManager`. Furthermore, `PermissionType.BROWSER` and `PermissionType.FILE_SYSTEM` are `RiskLevel.MEDIUM` (`permissions.py:8-10`), so `is_dangerous()` returns `False` (`permissions.py:21-24`).
  - `apps/backend/app/ai/plugins/api_router.py:17-34`: `ApiRouter.route_request` does not accept `approval_token` or `user_id`.
  - `apps/backend/app/ai/plugins/builtins/browser_plugin.py:26-105` & `apps/backend/app/ai/automation/browser_controller.py:60-190`: `BrowserPlugin.open_url` consumes the `open_url` token (`browser_plugin.py:34-41`) and calls `BrowserController().navigate_url(url)`, which triggers `ChromeCDPBrowserProvider._ensure_browser_started()` (`chrome_cdp_provider.py:60-76`) with `approval_token=None` for `"open_application"` — failing on cold start (`REGRESSION`). Meanwhile, `BrowserController` itself has no `SecurityEngine` checks when called directly (`navigate_url`, `click_element`, `fill_input`, `fill_form`, `submit_form`).

### Area B — `AutomationRuntime` & `ApplicationLauncher`
- **Verified Fixed (`Static` / `RUNTIME UNVERIFIED`):**
  - `apps/backend/app/ai/automation/automation_runtime.py:63-97`: Pre-flights `DESKTOP` `launch` using non-consuming `approval_manager.verify_approval(approval_token=token, tool_name="open_application", arguments={"app_name": app, "args": launch_args}, user_id=user_id)` and dispatches to `DesktopController.launch_application` -> `ApplicationLauncher.launch`, which atomically consumes the token via `SecurityEngine.enforce_security_check` (`apps/backend/app/ai/automation/application_launcher.py:23-30`) with matching `{"app_name": app_name_or_path, "args": args}`.
  - `apps/backend/app/ai/desktop_automation/application_launcher.py:210-303`: Enforces strict allowlist (`KNOWN_EXECUTABLES` + `EXE_ALIAS_MAP`), rejects `DISALLOWED_INTERPRETERS` and `DISALLOWED_CLI_FLAGS`, refuses fallback on Native Bridge `DENIED`/`UNSUPPORTED_CAPABILITY`/`UNAUTHORIZED_BRIDGE_SESSION`/`MISSING_BRIDGE_SESSION`/`OPERATION_RESTRICTED`, spawns with `shell=False`, and `terminate_application` (`L320-355`) matches exact process basenames with `PROTECTED_SYSTEM_PROCESSES` and `pid <= 4` checks.
- **Verified Remaining Issue:**
  - `apps/backend/app/ai/automation/application_launcher.py:31`: `arg_list = [args] if args else None` wraps a `list` argument in a nested `list` (`[["--flag"]]`) when callers such as `AIGateway.open_application` pass `args=[...]` (`ai_gateway.py:725-740`), causing `subprocess.Popen` (`cmd = [exe_path] + arguments`) to fail with a `TypeError` at runtime.

### Area C — Unified Approval Architecture
- **Verified Fixed (`Static` / `RUNTIME UNVERIFIED`):**
  - `apps/backend/app/security/approval_manager.py:77-355`: `ServerApprovalManager` enforces CSPRNG IDs (`appr_` + 16 random bytes), canonical SHA-256 argument binding (`canonicalize_arguments_hash`), single-use `APPROVED -> CONSUMED` transition under `RLock`, expiry checks, and non-admin identity matching.
  - `apps/backend/app/ai/gateway/ai_gateway.py:456-496`: `request_approval`, `approve`, `reject`, `pending_approvals` delegate directly to `ServerApprovalManager` and strip `is_approved`/`approved`.
  - `apps/backend/app/ai/safety/safety_engine.py:56-97` & `approval_queue.py:16-30`: Cached consent bypass removed; `ApprovalQueue.resolve(..., approved=True)` raises `PermissionError`.
  - `apps/backend/app/ai/execution/approval_handler.py:19-66`: Exception auto-grant removed; validates via `approval_manager.validate_and_consume_approval` or creates pending approval and raises `ApprovalRequiredError`.
- **Verified Remaining Issue:**
  - `apps/backend/app/ai/execution/mission_executor.py:59-64` & `plugin_executor.py:17-42`: `MissionExecutor.run_plan` consumes the step token in `ApprovalHandler.verify_approval` *before* invoking `PluginExecutor.execute_step`, and `PluginExecutor` never passes `approval_token` or `user_id` into `PluginEngine.execute_plugin`. Thus any real sensitive plugin (`DesktopPlugin`, `BrowserPlugin`, `FilePlugin.write_file`) fails closed even after approval.
  - `apps/backend/app/ai/workflow/workflow_engine.py:48, 128-145` & `apps/backend/app/ai/workflow/approval_manager.py:11-38`: Maintain an un-unified in-memory boolean `ApprovalManager` (`resolve_approval` sets `"approved"` without `ServerApprovalManager` or user checks).

### Area D — Mission Approval Lifecycle
- **Verified Fixed (`Static` / `RUNTIME UNVERIFIED`):**
  - `apps/backend/app/api/v1/missions_router.py:117-135, 410-599`: `create_mission` records `owner_user_id`; `GET /missions/{id}/approval` (`L410-454`) performs pure read-only queries ordered by `created_at.desc()`; `POST /approval/prepare` (`L457-507`) creates `ServerApprovalManager` records bound to `owner_user_id`; `POST /approval` (`L510-600`) binds to the exact `PENDING` row matching `payload.approvalId` + `tool_name` and transitions `mission.status = "APPROVED"` (never fake `EXECUTING`).
  - `apps/frontend/src/services/api/dashboardApiService.ts:377-428` & `apps/frontend/src/hooks/useDashboardData.ts:160-181`: Frontend prepares/approves, then explicitly calls `POST /missions/{id}/resume` with `approvalToken`, mapping React mission status from server-returned `missionStatus`.
- **Verified Remaining Defects & Regressions:**
  1. **Missing ownership enforcement on mutating mission endpoints (`missions_router.py:190-207, 299-301, 311-327, 457-507, 603-618`):** `pause_mission`, `cancel_mission`, `delete_mission`, `prepare_approval_request`, and the `else:` branch of `resume_mission` (`L300-301`, which sets `mission.status = "EXECUTING"`) only check `PermissionChecker("platform:write")` and do **not** verify `owner_user_id == claims["user_id"]` (or admin role). Additionally, `L480` allows any caller to claim `owner_user_id` if missing from legacy `metadata_json`.
  2. **Admin-approved mission resume `403` lockout (`missions_router.py:257-297, 480, 555`):** `POST /approval/prepare` sets `PendingApprovalRecord.user_id = owner_user_id` (the creator). If an admin approves the request (`POST /approval`, `is_admin=True`) and then calls `POST /resume`, `resume_mission` passes `user_id = str(claims.get("user_id") or "")` (the admin's ID!) to `UnifiedToolRegistry.execute_tool` / `validate_and_consume_approval`, which fails closed because `record.user_id != admin_user_id`.
  3. **Stale `MissionApprovalModel.status` (`missions_router.py:283-297`):** `resume_mission` records `meta["approval_resumed_completed"] = True` on `MissionModel` but never updates `approved_row.status` to `"CONSUMED"`.
  4. **Orphaned token event in `SecurityApprovalBanner.tsx:82-89`:** `nova:approval-token-issued` has zero listeners anywhere in `apps/frontend/src`, and `useConversation.ts:124-184` mutates approval state only locally in memory.

### Area E — `CodeExecutor` Output Restrictions
- **Verified Fixed (`Static` / `RUNTIME UNVERIFIED`):**
  - `apps/backend/app/ai/coding/code_executor.py:59-67, 117-278, 301-414`: `shell=False` strictly enforced; `SHELL_METACHAR_PATTERNS` & `DISALLOWED_SHELLS_AND_INTERPRETERS` rejected; `_resolve_workspace_cwd` and `_assert_arg_path_within_workspace` normalize case (`os.path.normcase(os.path.realpath(...))`); `_is_trusted_tool_executable` rejects binaries resolved inside workspace or temp directories; separated and combined `OUTPUT_WRITING_FLAGS` (`--output`, `-o`, `-o<path>`, `--junitxml`, `--cov-report`, `--fix`, `--fix-only`, etc.) require `ServerApprovalManager`.
- **Verified Remaining Gaps:**
  - `apps/backend/app/ai/coding/code_executor.py:59-67, 212-276`:
    - Omitted file-writing / file-mutating flags remain executable with `requires_approval=False`: **`ruff check --add-noqa`** (modifies source files in place), **`mypy --cobertura-xml-report` / `--html-report` / `--xslt-html-report` / `--txt-report` / `--xslt-txt-report` / `--linecount-report` / `--lineprecision-report` / `--any-exprs-report`** (note: exact set check `--html` does not match `--html-report`), **`eslint --cache-location`**, **`tsc --noEmit --incremental`**, **`pytest --basetemp`**, **`pytest --pastebin`** (network upload), **`jest --coverage` / `vitest run --coverage`**.
    - `npm test`, `npm run test|lint|typecheck`, `pnpm test`, `pnpm run test|lint|typecheck` run without approval, executing workspace `package.json` scripts.

### Area F — Subprocess Security
- **Verified Fixed (`Static` / `RUNTIME UNVERIFIED`):**
  - `render_job_manager.py:105-200` and `simulation_job_manager.py:100-198`: Validate `blender.exe` inside `Program Files` / `Program Files (x86)`, enforce `WorkspaceSecurityGuard` on script, output/cache, and scene paths, and enforce `SecurityEngine.enforce_security_check(..., require_approval=True)` before `subprocess.Popen(..., shell=False)`.
  - `blender_adapter.py:945-990, 1061-1091`: Validates Blender install under `Program Files`, checks `blend_filepath` against `WorkspaceSecurityGuard`, and enforces `blender_execute_bpy` approval.
  - `chrome_cdp_provider.py:33-124`: Restricts Chrome/Edge binary lookup to trusted Windows directories and enforces `open_application` approval in `_ensure_browser_started`.
  - `unified_tool_registry.py:806`: `capture_screenshot` set to `ToolPermissionLevel.SENSITIVE`.
- **Verified Remaining Defects:**
  - `blender_adapter.py:935-972` & `application_adapter.py:735`: `build_bpy_script` interpolates `params["filepath"]` directly into `bpy.ops.wm.save_as_mainfile(filepath='{filepath}')` without `WorkspaceSecurityGuard` containment or binding in `execute_bpy`'s `arguments` dict; `BlenderApplicationAdapter.execute` calls `execute_bpy` without forwarding `approval_token` or `user_id`; `os.remove(script_path)` (`L990`) is not inside `finally`.
  - `apps/backend/app/ai/coding/code_context_manager.py:47-48`: `subprocess.run(["rg", "-n", "-i", "--max-columns", "200", query, root_dir])` lacks `"--"` end-of-options delimiter, enabling ripgrep CLI flag injection (e.g. `query="--pre=..."`).
  - `apps/backend/app/agents/software_engineer/testing/utils.py:31-54`: Un-allowlisted generic `run_subprocess_command(args, cwd, timeout)` wrapper exists without `CodeExecutor` or workspace restrictions.

### Area G — Windows Reliability
- **Verified Fixed (`Static` / `RUNTIME UNVERIFIED`):**
  - `apps/backend/app/ai/desktop_automation/win32_api_wrapper.py:121-194, 401-480, 610-693`: Configures pointer-safe x64 `argtypes`/`restype`, checks `bitblt_ok` (`L634-640`) and `scanlines <= 0 or scanlines != height` (`L651-657`) cleanly releasing GDI handles in `finally` (`L688-693`), and uses deterministic HWND/exact-process/exact-title matching for `close_window_by_name` (`exact_only=True`) with `PROTECTED_PROCESS_NAMES` and `PROTECTED_WINDOW_CLASSES` checks (`L454-472`).
  - `apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts:90-99, 521-590`: `isPidAlive` treats `err?.code === 'EPERM'` as alive; `resolveCanonicalWorkspacePath` resolves nearest existing ancestor via `fs.realpathSync` and reconstructs missing segments with Windows case-insensitive comparison; HMAC v1 token verification bounds expiry (`L196-231`) and cleans up stale PIDs/expired session files (`L102-121`).
  - `apps/frontend/src/features/native-bridge/security/executableRegistry.ts:175-225`: `resolveExecutableAsync` enforces anchored Windows directory prefixes resolved via `path.win32.resolve` (`SystemRoot`, `ProgramFiles`, `ProgramFiles(x86)`, `LOCALAPPDATA`, `APPDATA`).
- **Verified Remaining Windows / Smart App Control Defects:**
  - `apps/frontend/src/features/native-bridge/server/windowsNativeHelper.ts:111-199` (and throughout helper methods): **Still invokes `powershell.exe -NoProfile -NonInteractive -Command "Add-Type ..."`** when executing desktop actions via Native Bridge `:3001`, creating dynamic C# compilation overhead and Smart App Control exposure on the primary execution path (`UnifiedToolRegistry` prioritizes Native Bridge before `Win32ApiWrapper` `ctypes`).
  - `apps/backend/app/api/v1/voice_router.py:420-467`: `_synthesize_audio_payload` falls back to `powershell` + `Add-Type -AssemblyName System.Speech` if `.venv-stt` or `isolated_tts_worker.py` is unavailable or fails.

---

## 5. Comprehensive Vulnerability & Finding Register

| ID | Severity | File Path & Exact Lines | Vulnerable Execution Path | Impact | Origin | Required Remediation |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **F-01** | **CRITICAL** | `apps/backend/app/ai/workflow/branching_engine.py:6-17` (`L14`); `workflow_engine.py:45` | `AIGateway.execute_workflow` -> `WorkflowEngine` -> `BranchingEngine.select_branch` -> `eval(condition_expr, {}, context_vars)` | **Arbitrary Python RCE**: `{}` globals still exposes `__builtins__` to `condition_expr` (`__import__('os')...`). | Newly discovered | Remove `eval()` completely; parse safe boolean/comparison AST nodes against `context_vars` only. |
| **F-02** | **HIGH** | `apps/backend/app/ai/plugins/permission_manager.py:20-50`; `execution_manager.py:56-88`; `api_router.py:17-34`; `permissions.py:6-24` | `ApiRouter.route_request` -> `ExecutionManager.execute_capability` -> `verify_permissions` (without `tool_name`) -> `ExecutionRequest(parameters=raw_parameters)` | Non-empty fake `approval_token` passes `PermissionManager` unverified; `BROWSER`/`FILE_SYSTEM` not classified dangerous; raw `is_approved` not stripped on `ExecutionRequest`. | Unresolved Phase 0.5B gap | Require `tool_name` + `safe_params` in `PermissionManager.verify_permissions` and reject `tool_name is None`; pass `safe_params` in `ExecutionRequest`; thread `approval_token`/`user_id` into `ApiRouter`; update `permissions.py` if plugin boundary must gate `BROWSER`/`FILE_SYSTEM` writes. |
| **F-03** | **HIGH** | `apps/backend/app/ai/plugins/builtins/browser_plugin.py:26-105`; `browser_controller.py:60-195`; `chrome_cdp_provider.py:60-85` | `BrowserPlugin.open_url` (consumes `open_url` token) -> `BrowserController.navigate_url` -> `ChromeCDPBrowserProvider._ensure_browser_started` (`enforce_security_check("open_application", token=None)`) | **Broken cold-start flow (`REGRESSION`)** after token consumption, plus un-gated `BrowserController` methods (`navigate_url`, `click_element`, `fill_form`, `submit_form`) when Chrome CDP is running or called directly. | Regression + Unresolved gap | Separate CDP session bootstrap approval or carry scoped session authorization; enforce `SecurityEngine` checks consistently at `BrowserController` boundaries without double-consumption. |
| **F-04** | **HIGH** | `apps/backend/app/api/v1/missions_router.py:190-330, 457-507, 603-618` | Any user with `platform:write` calling `pause`, `cancel`, `delete`, `prepare`, or `resume` (when no active `approved_row` or after resume), OR admin calling `resume` after approving a non-admin mission | Cross-user mission hijacking/deletion/status spoofing; un-owned legacy mission hijacking; admin-approved missions fail `403` when admin resumes (`record.user_id != admin_id`); `MissionApprovalModel` stays `APPROVED` instead of `CONSUMED`. | Unresolved gap + Regression | Enforce strict `owner_user_id` / admin RBAC check on all mission routes; transition `MissionApprovalModel.status` to `CONSUMED` on resume; allow authorized admin `user_id` handover or re-bind executor identity safely during admin approval. |
| **F-05** | **HIGH** | `apps/backend/app/ai/coding/code_context_manager.py:44-56` (`L47-48`) | `CodeContextManager.search_codebase(..., search_type="text")` -> `subprocess.run(["rg", "-n", "-i", "--max-columns", "200", query, root_dir])` | **Command flag injection / RCE**: caller/LLM-controlled `query` starting with `-` (e.g. `--pre=calc.exe`) is interpreted by ripgrep as an executable preprocessor flag. | Newly discovered | Insert `"--"` before `query` and enforce `WorkspaceSecurityGuard` on `root_dir`. |
| **F-06** | **HIGH** | `apps/frontend/src/features/native-bridge/server/windowsNativeHelper.ts:111-199` (and throughout); `voice_router.py:420-467` | Primary execution via `NativeBridgeClient` (`:3001`) -> `WindowsNativeHelper` -> `powershell.exe ... Add-Type ...`; TTS worker miss -> `powershell ... Add-Type System.Speech` | Primary Windows control path triggers dynamic C# `Add-Type` compilation under PowerShell on Windows 11, conflicting with Smart App Control compatibility goals. | Unresolved Windows compatibility gap | Replace `Add-Type` PowerShell invocations in `WindowsNativeHelper` with pre-signed native helper / pure `ctypes` Python path; avoid `Add-Type` TTS fallback by bundling/validating local worker or Windows SAPI COM via `ctypes`/`comtypes`. |
| **F-07** | **HIGH** | `apps/backend/app/ai/desktop_automation/blender_adapter.py:935-990`; `application_adapter.py:735` | `BlenderApplicationAdapter.execute` -> `execute_bpy(validated_params)` -> `build_bpy_script` (`save_file`: `filepath='{filepath}'`) | `save_file` `filepath` is interpolated without `WorkspaceSecurityGuard` containment and not bound into `execute_bpy` approval hash; `BlenderApplicationAdapter` omits `approval_token`/`user_id`; `os.remove(script_path)` skipped on timeout. | Unresolved gap | Enforce `WorkspaceSecurityGuard` on `params["filepath"]`, include full validated action parameters in `execute_bpy` approval hash, pass `approval_token`/`user_id`, and clean `script_path` in `finally`. |
| **F-08** | **MEDIUM** | `apps/backend/app/ai/coding/code_executor.py:59-67, 212-276` | `CodeExecutor.execute_command` with `ruff check --add-noqa`, `mypy --html-report`/`--cobertura-xml-report`, `eslint --cache-location`, `tsc --noEmit --incremental`, `pytest --basetemp`/`--pastebin`, `jest/vitest --coverage`, or `npm test` | Source file mutation (`--add-noqa`), arbitrary workspace file writes/caches, or test network upload (`--pastebin`) execute with `requires_approval=False`. | Incomplete Phase 0.5B remediation | Expand `OUTPUT_WRITING_FLAGS` / tool-specific argument rules (or enforce strict read-only flag allowlisting per tool); block `--pastebin` and network flags; gate mutating/cache-writing runs. |
| **F-09** | **MEDIUM** | `apps/backend/app/ai/execution/mission_executor.py:59-64`; `plugin_executor.py:17-42` | `ExecutionRuntime` -> `MissionExecutor.run_plan` -> `ApprovalHandler.verify_approval` (consumes token) -> `PluginExecutor.execute_step` (no token passed) | Double-gate / dropped-token regression breaks approved sensitive steps in legacy `ExecutionRuntime`; meanwhile `WorkflowEngine` uses separate in-memory boolean `ai/workflow/approval_manager.py`. | Unresolved + Regression | Use non-consuming `verify_approval` in `ApprovalHandler` pre-flight and pass `approval_token` + `user_id` into `PluginExecutor` -> `PluginEngine.execute_plugin`; retire `ai/workflow/approval_manager.py`. |
| **F-10** | **MEDIUM** | `apps/frontend/src/features/dashboard/components/SecurityApprovalBanner.tsx:82-89`; `useConversation.ts:124-184` | `SecurityApprovalBanner` issues `nova:approval-token-issued`; `ConversationThread`/`NovaMessage` invokes `useConversation.handleApproveAction` | `nova:approval-token-issued` has zero listeners across `apps/frontend/src` (issued chat approval tokens are lost); `useConversation` approval/rejection is local UI state only without backend API calls. | Unresolved frontend integration gap | Wire `useUniversalCommand` / chat client to listen for `nova:approval-token-issued` and resend/resume with `approval_token`; connect `useConversation` approval actions to `/api/v1/inference/approvals/...`. |
| **F-11** | **MEDIUM** | `apps/backend/app/ai/automation/desktop_controller.py:72-94`; `window_manager.py:51-71`; `automation/application_launcher.py:31` | `DesktopController.focus_window` / `control_window` (`str(action)`); `ApplicationLauncher.launch` (`arg_list = [args]`) | `focus_window` lacks security check; `control_window` passes `str(WindowAction)` mismatching string action values while `WindowManager` simulates 3 hardcoded windows and ignores `CLOSE`; `arg_list = [args]` breaks list-typed `args`. | Unresolved + bug | Fix `action.value`, normalize `args` type (`args if isinstance(args, list) else ([args] if args else None)`), and deprecate simulated `ai/automation/window_manager.py` in favor of `Win32ApiWrapper`. |
| **F-12** | **MEDIUM** | `apps/backend/app/ai/desktop_automation/engine.py:338-348`; `file_manager.py:32-75` | `UniversalDesktopAutomationEngine.file_operation("read", ...)` -> `FileManager.perform_file_operation` | `read`/`inspect` skips `ServerApprovalManager` AND `FileManager` skips `WorkspaceSecurityGuard.validate_file_access` (allowing metadata/read access to workspace `.env` or secret configs without extension check). | Unresolved gap | Enforce `validate_file_access` (or explicit secret-file deny rules + `SecretRedactor`) inside `FileManager` read/inspect operations. |
| **F-13** | **LOW** | `apps/backend/app/agents/software_engineer/testing/utils.py:31-54`; `generator/template_engine.py:34,41`; `windowsApplicationAdapter.ts:57`; `windowsWindowAdapter.ts:33` | Helper functions / template strings / secondary TS adapters with empty `sessionToken: ''` | `testing/utils.py` exposes un-gated `subprocess.run`; generated FastAPI templates omit `PermissionChecker`; secondary TS adapters fail closed with `MISSING_BRIDGE_SESSION` when called directly. | Cross-cutting hygiene | Add `WorkspaceSecurityGuard` to `testing/utils.py` or route through `CodeExecutor`; add `PermissionChecker` to `template_engine.py`; deprecate unused direct TS adapters. |

---

## 6. Security Bypass & Execution-Path Map

```text
[1] Hardened Primary Agent / Inference Path (PROTECTED STATICALLY, PENDING RUNTIME)
    POST /api/v1/inference/chat | /stream | /agents/execute
      └─ PermissionChecker("inference:chat|stream")
      └─ AgentExecutionEngine / DynamicToolEngine (verify_approval pre-flight, clears token after use)
      └─ UnifiedToolRegistry.execute_tool (JSON Schema + ServerApprovalManager.validate_and_consume_approval + WorkspaceSecurityGuard)
      └─ ApplicationLauncher / CodeExecutor / Win32ApiWrapper (ctypes) OR NativeBridgeServer (:3001 HMAC/Bearer)

[2] Mission Approval & Resume Path (PARTIAL / BROKEN OWNERSHIP & ADMIN LOCKOUT)
    POST /api/v1/missions/{id}/approval/prepare  [platform:write, NO owner check]
      └─ POST /api/v1/missions/{id}/approval     [binds owner_user_id; admin approval locks out admin resume]
      └─ POST /api/v1/missions/{id}/resume       [executes UnifiedToolRegistry if approved_row else spoofs EXECUTING]
    pause / cancel / delete                      [platform:write only; NO owner_user_id check]

[3] Plugin Execution Path (BYPASSABLE AT PERMISSION_MANAGER, BLOCKED AT CONTROLLERS EXCEPT MOCKS)
    ApiRouter.route_request [no token/user] -> ExecutionManager.execute_capability [omits tool_name, passes raw params]
      └─ PermissionManager.verify_permissions [skips ServerApprovalManager if tool_name is None]
      └─ FilePlugin (guarded) / DesktopPlugin (guarded) / BrowserPlugin (cold-start token mismatch) / Terminal|Email (mocks)

[4] Secondary / Legacy Execution & RCE Surfaces (BYPASSES IDENTIFIED)
    AIGateway.execute_workflow -> WorkflowEngine -> BranchingEngine.select_branch -> eval(..., {}, context_vars) [F-01 CRITICAL]
    CodeContextManager._search_text -> subprocess.run(["rg", ..., query, root_dir]) [F-05 HIGH: rg --pre injection]
    NativeBridgeServer -> WindowsNativeHelper -> powershell.exe -Command "Add-Type ..." [F-06 HIGH: SAC incompatible]
    BlenderApplicationAdapter.execute -> execute_bpy (no token/user; uncontained save_file) [F-07 HIGH]
    Legacy Lower Controllers (BrowserController, MouseController, KeyboardController) [un-gated if called directly]
```

---

## 7. Exact Remediation Priorities

1. **Priority 1 (Immediate — Stop RCE & Flag Injection):**
   - Replace `eval()` in `apps/backend/app/ai/workflow/branching_engine.py:14` with an explicit AST safe-expression evaluator.
   - Add `"--"` before `query` in `apps/backend/app/ai/coding/code_context_manager.py:47` and validate `target_dir` with `WorkspaceSecurityGuard`.
2. **Priority 2 (Close Permission & Token Handoff Gaps):**
   - Require non-None `tool_name` and canonical `safe_params` in `PermissionManager.verify_permissions`; pass them from `ExecutionManager.execute_capability`, pass `safe_params` into `ExecutionRequest`, and add `approval_token`/`user_id` to `ApiRouter.route_request`.
   - Fix `BrowserPlugin` / `BrowserController` / `ChromeCDPBrowserProvider` token lifecycle and enforce `SecurityEngine` at `BrowserController` boundaries.
   - Fix `MissionExecutor` / `ApprovalHandler` / `PluginExecutor` token propagation (non-consuming pre-flight, pass token/user to `PluginEngine`).
3. **Priority 3 (Fix Mission Ownership & Admin Resumption):**
   - Enforce `owner_user_id` (or `admin` override) on `pause`, `cancel`, `delete`, `prepare`, and fallback `resume` in `missions_router.py`.
   - Resolve admin-approval vs `user_id` mismatch cleanly on `POST /missions/{id}/resume` and transition `MissionApprovalModel.status` to `"CONSUMED"`.
   - Wire `nova:approval-token-issued` in `useUniversalCommand` / chat UI and connect `useConversation` approvals to backend endpoints.
4. **Priority 4 (Eliminate Remaining `Add-Type`, Blender & `CodeExecutor` Gaps):**
   - Replace `powershell.exe ... Add-Type` in `WindowsNativeHelper` (`windowsNativeHelper.ts`) and `voice_router.py` TTS fallback.
   - Enforce `WorkspaceSecurityGuard` on `BlenderAdapter.build_bpy_script` `save_file` `filepath`, pass `approval_token`/`user_id` from `BlenderApplicationAdapter.execute`, and use `try...finally` for temp script deletion.
   - Restrict/gate remaining output-writing and mutation flags in `code_executor.py` (`--add-noqa`, `mypy --*-report`, `eslint --cache-location`, `tsc --incremental`, `pytest --basetemp`/`--pastebin`, `--coverage`).

---

## 8. Runtime Verification Requirements (Blocked Until Remediation)

Once all Priority 1–4 fixes pass independent static re-verification (Phase 0.5D), controlled Windows 11 runtime verification must execute and verify:
1. **Static & Build Tooling:** `mypy` / `ruff` / `pytest` (backend), `tsc --noEmit` / `vite build` / `eslint` (frontend).
2. **Smart App Control & Defender Validation:** Live execution of `Win32ApiWrapper` (`ctypes`) screenshot (`BitBlt`/`GetDIBits`), window enumeration/focus/close, and `SendInput` with Smart App Control active and zero Defender/CodeIntegrity blocks; verify Native Bridge does not trigger `Add-Type` blocks.
3. **Live Security & Approval Tests:**
   - Unauthenticated / non-owner `/missions/*` and `/workflows/*` calls return `401`/`403`.
   - `POST /missions/{id}/approval/prepare -> POST /approval -> POST /resume` works for mission owner and admin without `403` lockout, consumes token once, and rejects replays (`403`/`400`).
   - `CodeExecutor` denies `rg --pre`, `ruff --add-noqa`, and external `-o` destinations without approval.
   - `BranchingEngine` rejects arbitrary code strings such as `__import__('os').system(...)`.
   - `NativeBridgeServer` enforces HMAC/rotating bearer session token and cleans up `bridge_session.json` across restarts and `EPERM` PIDs.

---

## 9. Final Go / No-Go Decision

- **Final Audit Verdict:** **FAIL**
- **Go / No-Go for Controlled Runtime Verification:** **NO-GO** — Security remediation is still required to resolve **1 Critical** (`F-01`) and **6 High** (`F-02` through `F-07`) defects plus **5 Medium** gaps before runtime verification can be safely authorized.
- **Phase 0 Gate:** **Phase 0 is NOT COMPLETE.**
