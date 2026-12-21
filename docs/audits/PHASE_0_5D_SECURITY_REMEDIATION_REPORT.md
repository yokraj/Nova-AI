# Nova AI — Phase 0.5D Security Remediation Report

**Repository:** `C:\Projects\Nova-AI`  
**Audit Baseline:** `docs/audits/PHASE_0_5C_INDEPENDENT_SECURITY_AUDIT.md` (`F-01` through `F-13`)  
**Target Platform & Restrictions:** Windows 11 local-first architecture preserved; zero Git commands executed; zero tests/builds/linters/runtime verification run; zero processes started/stopped; zero dependencies installed; zero Windows Security / Smart App Control changes made.  
**Runtime Verification Status:** **RUNTIME UNVERIFIED** (All changes are statically inspected only. Phase 0 is **NOT COMPLETE** pending independent static re-audit and separately authorized controlled Windows 11 runtime verification.)

---

## 1. Per-Finding Remediation Details (`F-01` through `F-13`)

### `F-01` (Critical) — Arbitrary Python RCE via `eval()` in `BranchingEngine.select_branch`
- **Original Vulnerability:** `BranchingEngine.select_branch` (`apps/backend/app/ai/workflow/branching_engine.py:14`) executed `eval(condition_expr, {}, context_vars)`. Because Python populates `__builtins__` when `{}` is passed as `globals`, any attacker/LLM-controlled `condition_expr` achieved arbitrary code execution (`__import__('os').system(...)`).
- **Files Modified:**
  - `apps/backend/app/ai/workflow/branching_engine.py`
- **Exact Implementation Changes:**
  - Removed `eval()` completely.
  - Implemented an explicit AST evaluator (`ast.parse(condition_expr, mode="eval")` + `_eval_node`) permitting only `Expression`, primitive `Constant` literals (`bool`, `int`, `float`, `str`, `None`), `Name` reads against `context_vars` (blocking `_`-prefixed identifiers and unknown variables), `List`/`Tuple` literals, boolean operators (`and`, `or`), unary operators (`not`, `+`, `-`), basic binary arithmetic (`+`, `-`, `*`, `/`, `//`, `%`), and comparisons (`==`, `!=`, `<`, `<=`, `>`, `>=`, `in`, `not in`, `is`, `is not`).
  - Added length (`512` chars) and AST node count (`64` nodes) bounds and fail-safe handling returning `"branch_default"` on disallowed or invalid syntax (preserving `"branch_true"` / `"branch_false"` / `"branch_default"`).
- **Execution Path Protection:** **Fully protected** against Python code execution across `WorkflowEngine.branching_engine` and `AIGateway.execute_workflow`.
- **Remaining Concerns:** None statically; runtime verification needed for complex branching expressions.
- **Status:** **FIXED (Static) / RUNTIME UNVERIFIED**

---

### `F-02` (High) — `PermissionManager` Token Verification Bypass & Unstripped Parameter Leak in `ExecutionManager`
- **Original Vulnerability:** `ExecutionManager.execute_capability` omitted `tool_name` and `parameters` when calling `PermissionManager.verify_permissions(...)`; `PermissionManager` skipped `approval_manager.verify_approval(...)` whenever `tool_name is None`, letting any non-empty fake string pass. `ExecutionManager` also passed raw unstripped `parameters` into `ExecutionRequest`, `ApiRouter.route_request` lacked `approval_token`/`user_id`, and `PluginBridge.execute_plugin_capability` swallowed exceptions into fake `{"status": "executed"}`.
- **Files Modified:**
  - `apps/backend/app/ai/plugins/permission_manager.py`
  - `apps/backend/app/ai/plugins/execution_manager.py`
  - `apps/backend/app/ai/plugins/api_router.py`
  - `apps/backend/app/ai/plugins/plugin_engine.py`
  - `apps/backend/app/ai/gateway/ai_gateway.py`
  - `apps/backend/app/ai/assistant/plugin_bridge.py`
  - `apps/backend/app/ai/plugins/builtins/terminal_plugin.py`
  - `apps/backend/app/ai/plugins/builtins/email_plugin.py`
- **Exact Implementation Changes:**
  - `PermissionManager.verify_permissions` now accepts `require_approval: bool = False`, rejects missing/blank `tool_name` when `require_approval` or dangerous permissions apply (`PermissionDeniedError`), and never skips `approval_manager.verify_approval`.
  - `ExecutionManager` adds `_resolve_capability_security(...)` mapping sensitive plugin capabilities (`desktop.*`, `browser.*`, `file.write_file`, `terminal.execute_command`, `email.send_email`, or any dangerous/HIGH/CRITICAL capability) to canonical `(tool_name, arguments)` aligned 1:1 with downstream `SecurityEngine` consumers; strips `is_approved`, `approved`, `approval_token`, and `user_id` from `safe_params`; forwards `safe_params` into both `PluginContext` and `ExecutionRequest`; and atomically consumes single-use tokens for external/non-self-consuming plugins.
  - Propagated `approval_token` and `user_id` across `ApiRouter.route_request`, `PluginEngine.execute_plugin`, `AIGateway.execute_plugin`, and `PluginBridge.execute_plugin_capability`.
  - Added `SecurityEngine.enforce_security_check` inside `TerminalPlugin.execute_command` (and explicitly disabled direct shell execution) and `EmailPlugin.send_email`. Removed silent fake-success exception handler in `PluginBridge`.
- **Execution Path Protection:** **Fully protected** at both `ExecutionManager`/`PermissionManager` and built-in capability boundaries.
- **Remaining Concerns:** Legacy unit tests in `tests/test_plugin_engine.py` that invoke `desktop.launch_app`, `browser.open_url`, or `email.send_email` without server approval tokens will now properly fail closed (`PermissionDeniedError`/`ApprovalRequiredError`) unless supplied valid `ServerApprovalManager` tokens.
- **Status:** **FIXED (Static) / RUNTIME UNVERIFIED**

---

### `F-03` (High) — `BrowserPlugin` Cold-Start Token Mismatch & Un-Gated `BrowserController` Methods
- **Original Vulnerability:** `BrowserPlugin.open_url` consumed `"open_url"` before calling `BrowserController.navigate_url`, causing `ChromeCDPBrowserProvider._ensure_browser_started()` to fail closed for `"open_application"` without a token on cold start (`REGRESSION`). Conversely, direct calls to `BrowserController` methods (`navigate_url`, `click_element`, `fill_input`, `fill_form`, `submit_form`, `download_file`, `upload_file`, `execute_javascript`, `take_screenshot`) lacked `SecurityEngine` checks, and CDP JS snippets used unquoted string interpolation.
- **Files Modified:**
  - `apps/backend/app/ai/plugins/builtins/browser_plugin.py`
  - `apps/backend/app/ai/automation/browser_controller.py`
  - `apps/backend/app/ai/automation/providers/chrome_cdp_provider.py`
  - `apps/backend/app/ai/automation/automation_runtime.py`
  - `apps/backend/app/ai/automation/engine.py`
  - `apps/backend/app/ai/services/browser_bridge.py`
- **Exact Implementation Changes:**
  - Centralized single-use `SecurityEngine.enforce_security_check` inside `BrowserController` across all mutating/navigating/JS/file/screenshot methods (`open_browser`, `close_browser`, `open_url`, `navigate_url`, `click_element`, `click_element_advanced`, `fill_input`, `clear_input`, `press_key`, `select_option`, `set_checkbox`, `scroll_page`, `hover_element`, `switch_tab`, `new_tab`, `close_tab`, `submit_form`, `fill_form`, `download_file`, `upload_file`, `take_screenshot`, `screenshot`, `refresh`, `back`, `forward`, `execute_javascript`), with `WorkspaceSecurityGuard` containment on `download_file`, `upload_file`, and `take_screenshot`.
  - Updated `BrowserPlugin` methods to forward `context.approval_token` and `context.user_id` directly to `BrowserController` (single consumption at controller boundary).
  - Updated `AutomationRuntime` to pre-flight `navigate`/`click`/`fill` non-consumingly (`approval_manager.verify_approval`) aligned with `BrowserController` and pass `approval_token`/`user_id`; wrapped `LocalAutomationEngine` outer-approved sequence execution in `with self.browser.authorized_sequence():` and `BrowserController.click_element_advanced` fallback in `with self.authorized_sequence():`.
  - Added ephemeral per-call controller capability grants (`issue_controller_grant`/`revoke_controller_grant`) on `ChromeCDPBrowserProvider` used exclusively by `BrowserController` after authorization succeeds, while keeping `SecurityEngine.enforce_security_check(action_name="open_application")` fail-closed for any direct un-authorized `ChromeCDPBrowserProvider` invocation (cold or warm port `9222`). Added `WorkspaceSecurityGuard` to `ChromeCDPBrowserProvider.screenshot` and switched JS selector/value interpolation to `json.dumps(...)`.
  - Forwarded `approval_token` and `user_id` in `BrowserBridge.navigate_and_interact`.
- **Execution Path Protection:** **Fully protected** across `BrowserPlugin`, `AutomationRuntime`, `LocalAutomationEngine`, `BrowserBridge`, `BrowserController`, and direct `ChromeCDPBrowserProvider` calls without cold-start token failure or double consumption.
- **Remaining Concerns:** Read-only inspection helpers (`observe_page`, `list_tabs`, `extract_structured_info`) still auto-attach to CDP via controller grants if browser was already started/accessible, while direct `ChromeCDPBrowserProvider().get_page_info()` calls without a controller grant still require `"open_application"` approval.
- **Status:** **FIXED (Static) / RUNTIME UNVERIFIED**

---

### `F-04` (High) — Missing Mission Ownership Checks & Admin-Approval Resume Lockout
- **Original Vulnerability:** `missions_router.py` only checked `PermissionChecker("platform:write|read")` without verifying `owner_user_id` on `pause`, `cancel`, `delete`, `prepare`, `get`, `list`, `checkpoints`, `execution-history`, and fallback `resume`; allowed claiming un-owned legacy missions; locked out approving admins with `403` during `POST /resume` (`PendingApprovalRecord.user_id != admin_user_id`); left `MissionApprovalModel.status` as `"APPROVED"` after resume; and allowed token cross-use across rows.
- **Files Modified:**
  - `apps/backend/app/api/v1/missions_router.py`
  - `apps/backend/app/security/approval_manager.py`
- **Exact Implementation Changes:**
  - Added `_is_platform_admin(claims)` and `_assert_mission_owner_or_admin(mission, claims)` in `missions_router.py` and enforced it on `get_mission`, `pause_mission`, `resume_mission`, `cancel_mission`, `list_checkpoints`, `create_checkpoint`, `get_execution_history`, `get_approval_request`, `prepare_approval_request`, `respond_approval`, and `delete_mission`, plus owner filtering in `list_missions` for non-admin users. Un-owned legacy missions now require `platform:admin` privileges.
  - Added `authorized_executor_id: Optional[str] = None` to `PendingApprovalRecord` (`approval_manager.py`), populated **only** when an authenticated admin (`is_admin=True`) approves via `ServerApprovalManager.approve(...)` (`L167`), and checked in both `verify_approval` and `validate_and_consume_approval` alongside `record.user_id` (blocking all third-party users).
  - Updated `resume_mission` to reject mismatched `approvalToken != expected_approval_id` (`403`), mark `approved_row.status = "CONSUMED"` on successful completion, and block fallback `EXECUTING` transitions (`409 Conflict`) when `mission.status` is `PENDING_APPROVAL` / `WAITING_APPROVAL`.
- **Execution Path Protection:** **Fully protected** on all `/api/v1/missions` endpoints and `ServerApprovalManager` token consumption.
- **Remaining Concerns:** `MissionModel.metadata_json` `owner_user_id` is stored inside JSON rather than a foreign-key column (preserved to avoid schema migrations/breaking DB compatibility).
- **Status:** **FIXED (Static) / RUNTIME UNVERIFIED**

---

### `F-05` (High) — Ripgrep Argument Injection (`--pre`) in `CodeContextManager`
- **Original Vulnerability:** `CodeContextManager._search_text` (`apps/backend/app/ai/coding/code_context_manager.py:47-48`) passed user/LLM-controlled `query` directly to `["rg", "-n", "-i", "--max-columns", "200", query, root_dir]` without `--` argument termination, enabling flag injection (e.g., `rg --pre=...`).
- **Files Modified:**
  - `apps/backend/app/ai/coding/code_context_manager.py`
- **Exact Implementation Changes:**
  - Added `"--"` before `query` and `root_dir`, enforced `shell=False` and `timeout=15`, rejected null bytes / non-string / empty queries, and validated `target_dir` through `WorkspaceSecurityGuard(root_dir=Path(self.root_dir)).resolve_workspace_path(target_dir)`.
- **Execution Path Protection:** **Fully protected.**
- **Remaining Concerns:** None statically.
- **Status:** **FIXED (Static) / RUNTIME UNVERIFIED**

---

### `F-06` (High) — Remaining PowerShell `Add-Type` Executions in `WindowsNativeHelper`, `voice_router.py`, and `isolated_tts_worker.py`
- **Original Vulnerability:** Primary `NativeBridgeServer` desktop helper (`windowsNativeHelper.ts`) executed `powershell.exe -NoProfile -NonInteractive -Command "Add-Type -MemberDefinition ..."` on every mouse/keyboard/window/screenshot call; `voice_router.py` fell back to inline `powershell Add-Type -AssemblyName System.Speech`; and `isolated_tts_worker.py` used PowerShell `Add-Type` for voice discovery and offline WAV synthesis.
- **Files Modified:**
  - `apps/backend/app/ai/desktop_automation/win32_api_wrapper.py`
  - `apps/frontend/src/features/native-bridge/server/windowsNativeHelper.ts`
  - `apps/backend/app/api/v1/voice_router.py`
  - `apps/backend/app/ai/voice/text_to_speech/isolated_tts_worker.py`
- **Exact Implementation Changes:**
  - Extended pure-Win32 `ctypes` `Win32ApiWrapper` (`win32_api_wrapper.py`) with `set_window_state_by_name`, `clipboard_get`, `clipboard_set`, `is_current_process_elevated`, `is_process_elevated` (via `user32.dll`, `kernel32.dll`, `advapi32.dll`), plus an allowlisted JSON dispatcher reading `NOVA_WIN32_PAYLOAD` (`_run_cli_dispatch`).
  - Rewrote `WindowsNativeHelper` (`windowsNativeHelper.ts`) to remove **all** `runPowerShell`, `powershell.exe`, and `Add-Type` calls, invoking `win32_api_wrapper.py` via `execFile(..., { shell: false })` with JSON in `NOVA_WIN32_PAYLOAD` and failing closed (`false`/`null`/`[]`) without falling back to PowerShell. Preserved all `NativeBridgeServer` HMAC/Bearer auth and origin checks untouched.
  - Removed inline `powershell ... Add-Type -AssemblyName System.Speech` fallback `#2` from `voice_router.py`, routing to `isolated_tts_worker.py` via `.venv-stt` or `sys.executable` (`shell=False`) and raising cleanly on failure.
  - Replaced `get_installed_sapi_voices()` in `isolated_tts_worker.py` with direct Windows Registry (`winreg`) reads (`zero PowerShell`, `zero Add-Type`).
- **Execution Path Protection:** **Primary desktop Native Bridge path and FastAPI `voice_router.py` are fully free of `powershell.exe` and `Add-Type` compilation.**
- **Remaining Concerns:** Inside `isolated_tts_worker.py:synthesize_local_sapi`, offline Windows SAPI WAV waveform generation (used when `--offline-only` / `--prefer-offline` is set or `edge-tts` fails offline) still calls `powershell` with static `Add-Type -AssemblyName System.Speech` (signed GAC assembly, **not** `-MemberDefinition` dynamic C# compilation; all inputs via `NOVA_TTS_*` env vars) because `.venv-stt` contains only `edge_tts` (no `comtypes`/`pywin32`/`pyttsx3`) and dependency installation is prohibited in Phase 0.5D. Moving offline SAPI synthesis off PowerShell completely requires installing `comtypes` or `pywin32` or a native C++/Rust SAPI helper in a future dependency-authorized phase.
- **Status:** **PARTIALLY FIXED (Static — Primary Bridge & `voice_router` `FIXED`; `isolated_tts_worker.py` offline `System.Speech` synthesis constraint documented) / RUNTIME UNVERIFIED**

---

### `F-07` (High) — Uncontained `save_file` Path & Missing Approval Binding/Propagation in Blender Execution
- **Original Vulnerability:** `BlenderAdapter.build_bpy_script` interpolated `params["filepath"]` directly into Python (`filepath='{filepath}'`) without `WorkspaceSecurityGuard` validation or binding in `execute_bpy`'s approval hash; `BlenderApplicationAdapter.execute` and `BaseApplicationAdapter.execute` omitted `approval_token`/`user_id` forwarding and caused un-tokenized `enforce_security_check` mismatches; `os.remove(script_path)` was skipped on exception/timeout.
- **Files Modified:**
  - `apps/backend/app/ai/desktop_automation/blender_adapter.py`
  - `apps/backend/app/ai/desktop_automation/application_adapter.py`
- **Exact Implementation Changes:**
  - Enforced `WorkspaceSecurityGuard().resolve_workspace_path(...)` on `save_file` / `blender_save_file` paths in `BlenderActionValidator.validate_action`, `build_bpy_script` (with `json.dumps(...)` string serialization), and `execute_bpy` immediately prior to execution.
  - Bound full sanitized parameters (`{"action_type": ..., "blend_filepath": ..., "params": clean_params}`) into `SecurityEngine.enforce_security_check("blender_execute_bpy", ...)` and wrapped temp script deletion in `try ... finally:`.
  - Updated `BaseApplicationAdapter.execute` and `BlenderApplicationAdapter.execute` (`application_adapter.py`) to extract and forward `approval_token`, `user_id`, and `blend_filepath` cleanly without un-tokenized pre-checks causing mismatches.
- **Execution Path Protection:** **Fully protected.**
- **Remaining Concerns:** Callers invoking `BlenderApplicationAdapter.execute` must supply `approval_token` and `user_id` via method args or `action.selector`/`action.parameters`.
- **Status:** **FIXED (Static) / RUNTIME UNVERIFIED**

---

### `F-08` (Medium) — Omitted Mutating / Output-Writing Flags in `CodeExecutor`
- **Original Vulnerability:** `CodeExecutor` omitted `ruff check --add-noqa`, `mypy` report/cache flags (`--html-report`, `--cobertura-xml-report`, `--xslt-*`, `--txt-report`, `--linecount-report`, `--lineprecision-report`, `--any-exprs-report`, `--sqlite-cache`, `--dump-type-stats`), `eslint --cache`/`--cache-location`, `tsc --incremental`, `pytest --basetemp`/`--resultlog`/`--pastebin`, and `jest/vitest --coverage`/`--coverage-directory`.
- **Files Modified:**
  - `apps/backend/app/ai/coding/code_executor.py`
- **Exact Implementation Changes:**
  - Added `--pastebin` to `DISALLOWED_ARG_FLAGS` (blocked unconditionally).
  - Added `--add-noqa`, `--resultlog`, `--cache`, `--cache-location`, `--basetemp`, `--coverage`, `--coverage-directory`, `--incremental`, `--cobertura-xml-report`, `--html-report`, `--xslt-html-report`, `--txt-report`, `--xslt-txt-report`, `--linecount-report`, `--lineprecision-report`, `--any-exprs-report`, `--sqlite-cache`, and `--dump-type-stats` to `OUTPUT_WRITING_FLAGS`, plus `startswith(...)` prefix matching for `--html-report`, `--cobertura-xml-report`, `--txt-report`, `--xslt-`, `--linecount-report`, `--lineprecision-report`, `--any-exprs-report`, `--basetemp`, `--cache-location`, and `--coverage`.
- **Execution Path Protection:** **Fully protected** for enumerated developer toolchains.
- **Remaining Concerns:** `npm test` / `pnpm test` / `npm run lint` still run repository `package.json` scripts without per-run approval (assumed trusted inside workspace unless recently modified by agent, which itself requires `create_file` / `file_write` approval).
- **Status:** **FIXED (Static) / RUNTIME UNVERIFIED**

---

### `F-09` (Medium) — `MissionExecutor` / `ApprovalHandler` Token Drop & Un-Unified `ai/workflow/approval_manager.py`
- **Original Vulnerability:** `MissionExecutor.run_plan` consumed tokens prematurely in `ApprovalHandler.verify_approval` *before* calling `PluginExecutor.execute_step`, and `PluginExecutor` dropped `approval_token`/`user_id` before `PluginEngine.execute_plugin`. `apps/backend/app/ai/workflow/approval_manager.py` still permitted standalone boolean approval resolution.
- **Files Modified:**
  - `apps/backend/app/ai/execution/approval_handler.py`
  - `apps/backend/app/ai/execution/mission_executor.py`
  - `apps/backend/app/ai/execution/plugin_executor.py`
  - `apps/backend/app/ai/workflow/approval_manager.py`
- **Exact Implementation Changes:**
  - Switched `ApprovalHandler.verify_approval` to **non-consuming** `approval_manager.verify_approval` bound via canonical `ExecutionManager._resolve_capability_security(...)`, expanded `DANGEROUS_ACTIONS` to cover `write_file`, `launch_app`, `open_url`, `click_element`, `fill_form`, `control_window`, `move_mouse`, `keyboard_input`, `execute_command`, and stripped control booleans.
  - Updated `MissionExecutor.run_plan` and `PluginExecutor.execute_step` to forward `approval_token` and `user_id` cleanly into `PluginEngine.execute_plugin` (where single-use consumption executes once).
  - Disabled boolean approval resolution (`result.approved=True` raises `PermissionError`) in `apps/backend/app/ai/workflow/approval_manager.py`.
- **Execution Path Protection:** **Fully protected.**
- **Remaining Concerns:** Legacy test `tests/test_execution_runtime.py::test_mission_execution` invokes `browser.open_url` without a server token and will require an approval token under fail-closed enforcement.
- **Status:** **FIXED (Static) / RUNTIME UNVERIFIED**

---

### `F-10` (Medium) — Orphaned `nova:approval-token-issued` Event & Local-Only `useConversation` Approval State
- **Original Vulnerability:** `SecurityApprovalBanner.tsx` dispatched `nova:approval-token-issued` with zero frontend listeners (`useUniversalCommand` never resumed pending commands on banner approval), and `useConversation.handleApproveAction`/`handleRejectAction` mutated local React state without calling backend `/inference/approvals/...` endpoints.
- **Files Modified:**
  - `apps/frontend/src/features/universal-command/hooks/useUniversalCommand.ts`
  - `apps/frontend/src/features/conversation/hooks/useConversation.ts`
- **Exact Implementation Changes:**
  - Added a `nova:approval-token-issued` window event listener in `useUniversalCommand.ts` (using a `currentCommandRef` to check `executionState === 'AWAITING_APPROVAL'` and matching `pendingApprovalId`) that resumes `executeViaBackendGateway` with the server-issued single-use `approvalToken`.
  - Updated `useConversation.handleApproveAction` and `handleRejectAction` to POST to `${APP_CONFIG.apiBaseUrl}/inference/approvals/${approvalId}/approve|reject` with Bearer `nova_auth_token`, update approval block status only after `res.ok`, and dispatch `nova:approval-token-issued` if a token is returned.
- **Execution Path Protection:** **Fully wired for command approval resumption and authenticated backend approval/rejection.**
- **Remaining Concerns:** `executeRealStreamingResponse` in `realConversationEngine.ts` does not yet carry an automated SSE replay hook for inline conversation message blocks triggered outside `useUniversalCommand`.
- **Status:** **FIXED (Static) / RUNTIME UNVERIFIED**

---

### `F-11` (Medium) — `DesktopController.focus_window` / `control_window` Enum Mismatch, Simulated `WindowManager`, & List-Args Corruption
- **Original Vulnerability:** `DesktopController.focus_window` lacked `SecurityEngine` enforcement; `DesktopController.control_window` serialized `str(WindowAction)` (`"WindowAction.CLOSE"`) instead of `action.value`; `ai/automation/window_manager.py` returned 3 hardcoded mock windows and silently no-oped `WindowAction.CLOSE`; `ai/automation/application_launcher.py:31` wrapped `list`-typed `args` into `[[...]]`.
- **Files Modified:**
  - `apps/backend/app/ai/automation/desktop_controller.py`
  - `apps/backend/app/ai/automation/window_manager.py`
  - `apps/backend/app/ai/automation/application_launcher.py`
- **Exact Implementation Changes:**
  - Added `SecurityEngine.enforce_security_check("activate_window", ...)` to `DesktopController.focus_window`, fixed `control_window` to use `action.value`, replaced simulated `WindowManager` methods with real `Win32ApiWrapper` ctypes operations (`list_visible_windows`, `focus_window_by_name`, `set_window_state_by_name`, `close_window_by_name`), and normalized `args` (`list`/`tuple` vs scalar) in `ai/automation/application_launcher.py`.
- **Execution Path Protection:** **Protected** across `DesktopController` and `ApplicationLauncher`.
- **Remaining Concerns:** Legacy lower-level `MouseController` and `KeyboardController` in `apps/backend/app/ai/automation/` update internal cursor/log state only unless wired to a provider; external callers should continue entering via `DesktopController` / `UnifiedToolRegistry`.
- **Status:** **FIXED (Static) / RUNTIME UNVERIFIED**

---

### `F-12` (Medium) — `FileManager` & `FilePlugin` Unfiltered Workspace Sensitive File Reads
- **Original Vulnerability:** `UniversalDesktopAutomationEngine.file_operation("read"|"inspect", ...)` skipped `ServerApprovalManager` AND `FileManager.perform_file_operation` skipped `WorkspaceSecurityGuard.validate_file_access`, permitting arbitrary extension/secret reads (e.g., `.env`, `.key`, `bridge_session.json`) inside workspace. `FilePlugin.read_file` relied solely on extension checks without explicit sensitive filename denial.
- **Files Modified:**
  - `apps/backend/app/ai/desktop_automation/file_manager.py`
  - `apps/backend/app/ai/plugins/builtins/file_plugin.py`
- **Exact Implementation Changes:**
  - Added explicit sensitive filename/extension denial (`.env`, `.env.local`, `.env.production`, `bridge_session.json`, `secrets.json`, `id_rsa`, `.pem`, `.key`, `.pfx`, `.p12`) and enforced `self.guard.validate_file_access(src)` inside `FileManager.perform_file_operation` (`read`/`inspect`) and `FilePlugin.read_file`.
- **Execution Path Protection:** **Protected** across `FileManager`, `FilePlugin`, and `UniversalDesktopAutomationEngine.file_operation`.
- **Remaining Concerns:** None statically.
- **Status:** **FIXED (Static) / RUNTIME UNVERIFIED**

---

### `F-13` (Low) — Cross-Cutting `testing/utils.py` Subprocess Helper & FastAPI Template Auth
- **Original Vulnerability:** `apps/backend/app/agents/software_engineer/testing/utils.py:run_subprocess_command` executed arbitrary `subprocess.run(args, cwd=cwd)` without workspace containment or interpreter checks; `generator/template_engine.py` emitted unauthenticated FastAPI endpoint snippets. (Secondary TS adapters `windowsApplicationAdapter.ts` and `windowsWindowAdapter.ts` already fail closed due to empty `sessionToken: ''`.)
- **Files Modified:**
  - `apps/backend/app/agents/software_engineer/testing/utils.py`
  - `apps/backend/app/agents/software_engineer/generator/template_engine.py`
- **Exact Implementation Changes:**
  - Updated `run_subprocess_command` to reject `CodeExecutor.DISALLOWED_SHELLS_AND_INTERPRETERS`, resolve `cwd` through `WorkspaceSecurityGuard().resolve_workspace_path(cwd)`, and enforce `shell=False`.
  - Added `PermissionChecker("platform:write|read")` dependencies to `DEFAULT_TEMPLATES["fastapi_endpoint"]` in `template_engine.py`.
- **Execution Path Protection:** **Protected.**
- **Remaining Concerns:** Direct TS adapters (`windowsApplicationAdapter.ts`, `windowsWindowAdapter.ts`) remain fail-closed (`MISSING_BRIDGE_SESSION`) when called outside backend FastAPI orchestration.
- **Status:** **FIXED (Static) / RUNTIME UNVERIFIED**

---

## 2. Static Verification & Regression Check Summary

Executed read-only `rg` verification confirming:
1. Zero remaining `eval(` calls in `apps/backend/app/ai/workflow`.
2. Zero remaining `powershell.exe` or `Add-Type` executions in `apps/frontend/src/features/native-bridge/server/windowsNativeHelper.ts` and `apps/backend/app/api/v1/voice_router.py`.
3. `apps/backend/app/api/v1/missions_router.py` invokes `_assert_mission_owner_or_admin` across every single-mission read/write endpoint (`get`, `pause`, `resume`, `cancel`, `checkpoints`, `execution-history`, `get_approval`, `prepare`, `respond_approval`, `delete`), and `ServerApprovalManager` tracks `authorized_executor_id`.
4. `apps/frontend/src/features/universal-command/hooks/useUniversalCommand.ts` subscribes to `nova:approval-token-issued` and `useConversation.ts` forwards approve/reject decisions to `/inference/approvals/...`.
5. `apps/backend/app/ai/coding/code_executor.py` includes `--add-noqa`, `--pastebin`, `--html-report`, and related report/cache flags.

**Potential Regressions Identified:**
- Tests written before Phase 0.5B/0.5D (`test_plugin_engine.py`, `test_execution_runtime.py::test_mission_execution`) that execute sensitive plugin actions (`browser.open_url`, `desktop.launch_app`, `email.send_email`) without a server approval token will fail closed as intended by the security policy unless updated to use `ServerApprovalManager` test tokens.
- `WindowsNativeHelper` now requires `python` + `win32_api_wrapper.py` to execute desktop actions from Native Bridge `:3001`; if Python is absent on PATH or outside `.venv`, Native Bridge helper methods fail closed cleanly rather than falling back to PowerShell `Add-Type`.

---

## 3. Final Verdict & Next Gate Requirement

- **Remediation Summary:** 12 of 13 findings (`F-01`–`F-05`, `F-07`–`F-13`) are **FIXED (Static) / RUNTIME UNVERIFIED**; 1 finding (`F-06`) is **PARTIALLY FIXED (Static) / RUNTIME UNVERIFIED** due to `isolated_tts_worker.py`'s offline `System.Speech` GAC dependency when `.venv-stt` lacks COM packages (`comtypes`/`pywin32`).
- **Independent Audit Requirement:** **YES — Another independent read-only verification audit (Phase 0.5E) IS REQUIRED** to verify all Phase 0.5D edits cleanly before authorizing controlled Windows 11 runtime verification (`pytest`, `tsc`, `eslint`, live RBAC, Mission resume, and Smart App Control validation).
- **Phase 0 Gate:** **Phase 0 is NOT COMPLETE.**
