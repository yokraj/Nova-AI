# Nova AI — Phase 0.5E Targeted Independent Security Verification Audit

**Repository:** `C:\Projects\Nova-AI`  
**Audit Scope:** Post-Phase 0.5D targeted read-only verification of `F-01` through `F-13` and direct Phase 0.5D modifications (`commit ca3a524`)  
**Restrictions Observed:** Strictly read-only across all source and config files; zero tests, builds, linters, Git commands, service actions, or dependency installs performed.  
**Audit Date:** 2026-12-21  

---

## 1. Executive Verdict

- **Final Verdict:** **CONDITIONAL PASS**
- **Recommendation:** **PROCEED TO CONTROLLED WINDOWS 11 RUNTIME VERIFICATION** (no remaining Critical or exploitable High static security vulnerabilities identified; only low-risk edge cases, dependency-constrained offline SAPI fallback, and expected fail-closed test-suite updates remain).
- **Phase 0 Completion Status:** **NOT COMPLETE** — all fixes are statically verified only (`RUNTIME UNVERIFIED`) and require successful controlled Windows 11 runtime verification before Phase 0 sign-off.

---

## 2. F-01 through F-13 Verification Matrix

| ID | Orig. Severity | Status | Exact File & Line Evidence | Brief Verification Findings & Required Action (if any) |
| :--- | :--- | :--- | :--- | :--- |
| **F-01** | **CRITICAL** | **FIXED** / **RUNTIME UNVERIFIED** | `apps/backend/app/ai/workflow/branching_engine.py:42-129` | `eval()` removed. `_eval_node` restricts AST to `Expression`, primitive `Constant`, non-dunder `Name` reads in `context_vars`, `List`/`Tuple`, `UnaryOp`, `BinOp` (`+,-,*,/,//,%`), `BoolOp`, `Compare`; caps length (`512`) and nodes (`64`); fails safely to `"branch_default"`. |
| **F-02** | **HIGH** | **FIXED** / **RUNTIME UNVERIFIED** | `apps/backend/app/ai/plugins/permission_manager.py:20-58`; `execution_manager.py:55-225`; `api_router.py:18-38`; `plugin_engine.py:114-135`; `plugin_bridge.py:15-40`; `terminal_plugin.py:19-41`; `email_plugin.py:19-39` | `PermissionManager.verify_permissions` no longer skips when `tool_name is None` (`L41-45`) and verifies via `approval_manager.verify_approval`. `ExecutionManager` maps canonical `(tool_name, arguments)`, strips `is_approved`/`approved`/`approval_token`/`user_id` before `ExecutionRequest` (`L160-217`), and consumes external plugins (`L183-193`). Token/user propagate across `ApiRouter`, `PluginEngine`, `AIGateway`, and `PluginBridge` (which re-raises denials). `TerminalPlugin` shell exec disabled and gated; `EmailPlugin.send_email` gated. |
| **F-03** | **HIGH** | **FIXED** / **RUNTIME UNVERIFIED** | `apps/backend/app/ai/plugins/builtins/browser_plugin.py:26-94`; `browser_controller.py:50-591`; `chrome_cdp_provider.py:34-94`; `automation_runtime.py:80-137`; `ai/automation/engine.py:156-157`; `browser_bridge.py:15-26` | Single-use `SecurityEngine` enforcement moved to `BrowserController` mutating methods; `BrowserPlugin` forwards tokens without pre-consumption; `AutomationRuntime` pre-flights `navigate`/`click`/`fill` non-consumingly; `LocalAutomationEngine` uses `authorized_sequence()`. `ChromeCDPBrowserProvider` uses ephemeral controller grants from `BrowserController` (`issue_controller_grant`/`revoke_controller_grant`) while blocking direct unapproved callers (`L83-94`), escapes JS via `json.dumps`, and checks `WorkspaceSecurityGuard` on screenshots. **Minor note (LOW):** read-only `BrowserController.observe_page`/`list_tabs` (`browser_controller.py:160-170, 323-329`) issue `_with_provider_session_grant()`, which could cold-start headless Chrome if disconnected. |
| **F-04** | **HIGH** | **FIXED** / **RUNTIME UNVERIFIED** | `apps/backend/app/api/v1/missions_router.py:23-49, 200-360, 560-715`; `apps/backend/app/security/approval_manager.py:45, 166-168, 237-244, 311-318` | `_assert_mission_owner_or_admin` enforces owner/admin access across all single-mission endpoints (`get`, `pause`, `resume`, `cancel`, `checkpoints`, `execution-history`, `get_approval`, `prepare`, `respond_approval`, `delete`) and filters `list_missions` for non-admins; un-owned missions require `platform:admin`. `ServerApprovalManager` sets `authorized_executor_id` strictly on authenticated admin approval so admin `POST /resume` succeeds without opening tokens to third parties. `resume_mission` checks `token != expected_approval_id`, marks `approved_row.status = "CONSUMED"`, and blocks `PENDING_APPROVAL` fallback. |
| **F-05** | **HIGH** | **FIXED** / **RUNTIME UNVERIFIED** | `apps/backend/app/ai/coding/code_context_manager.py:25-63` | Inserts `"--"` prior to `query` and `root_dir`, enforces `shell=False` and `timeout=15`, rejects null bytes / empty queries, and validates `target_dir` inside `self.root_dir` via `WorkspaceSecurityGuard`. |
| **F-06** | **HIGH** | **PARTIALLY FIXED** / **RUNTIME UNVERIFIED** | `apps/frontend/src/features/native-bridge/server/windowsNativeHelper.ts:75-282`; `win32_api_wrapper.py:590-913`; `voice_router.py:397-440`; `isolated_tts_worker.py:48-105, 207, 236` | Primary `NativeBridgeServer` (`WindowsNativeHelper`) and `voice_router.py` no longer spawn `powershell.exe` or `Add-Type`; `WindowsNativeHelper` dispatches via `execFile(..., { shell: false })` to `win32_api_wrapper.py` (`NOVA_WIN32_PAYLOAD`), failing closed if absent. `isolated_tts_worker.py:get_installed_sapi_voices()` uses `winreg` (zero PowerShell). **Remaining constrained item (LOW risk / compatibility):** `isolated_tts_worker.py:207, 236` offline `synthesize_local_sapi` still calls `powershell` with static signed-GAC `Add-Type -AssemblyName System.Speech` (no C# `-MemberDefinition` compilation; all dynamic inputs passed safely via `NOVA_TTS_*` env vars) because `.venv-stt` lacks COM libs (`comtypes`/`pywin32`). **Action:** replace with `comtypes`/native SAPI helper once dependency installs are authorized. |
| **F-07** | **HIGH** | **FIXED** / **RUNTIME UNVERIFIED** | `apps/backend/app/ai/desktop_automation/blender_adapter.py:606-614, 936-1025`; `application_adapter.py:160-260, 725-765` | Enforces `WorkspaceSecurityGuard` on `save_file` paths in `validate_action`, `build_bpy_script` (`json.dumps` escaping), and `execute_bpy`, binds full sanitized params in `ServerApprovalManager`, cleans temp scripts in `finally`, and forwards `approval_token`/`user_id`/`blend_filepath` in `BaseApplicationAdapter` & `BlenderApplicationAdapter` without mismatched pre-checks. |
| **F-08** | **MEDIUM** | **FIXED** / **RUNTIME UNVERIFIED** | `apps/backend/app/ai/coding/code_executor.py:55-74, 217-240` | Blocks `--pastebin`; gates `--add-noqa`, `mypy` report/cache flags (`--html-report`, `--cobertura-xml-report`, `--xslt-*`, `--txt-report`, `--linecount-report`, `--lineprecision-report`, `--any-exprs-report`, `--sqlite-cache`, `--dump-type-stats`), `--cache-location`, `--cache`, `--basetemp`, `--coverage*`, `--resultlog`, and `--incremental` via both exact set and prefix checks. |
| **F-09** | **MEDIUM** | **FIXED** / **RUNTIME UNVERIFIED** | `apps/backend/app/ai/execution/approval_handler.py:12-77`; `mission_executor.py:58-80`; `plugin_executor.py:19-46`; `ai/workflow/approval_manager.py:24-36` | `ApprovalHandler.verify_approval` uses non-consuming `verify_approval` aligned to `ExecutionManager._resolve_capability_security`; `MissionExecutor` & `PluginExecutor` forward `approval_token`/`user_id`; legacy boolean resolution disabled in `ai/workflow/approval_manager.py`. |
| **F-10** | **MEDIUM** | **FIXED** / **RUNTIME UNVERIFIED** | `apps/frontend/src/features/universal-command/hooks/useUniversalCommand.ts:281-319`; `useConversation.ts:154-200` | `useUniversalCommand` listens for `nova:approval-token-issued` and automatically resumes awaiting commands; `useConversation` sends `/inference/approvals/{id}/approve|reject` requests and updates UI only on `res.ok`. |
| **F-11** | **MEDIUM** | **FIXED** / **RUNTIME UNVERIFIED** | `apps/backend/app/ai/automation/desktop_controller.py:70-98`; `window_manager.py:15-89`; `ai/automation/application_launcher.py:20-45` | `focus_window` gated by `SecurityEngine`; `control_window` passes `action.value`; `WindowManager` delegates to real `Win32ApiWrapper` ctypes instead of 3 simulated windows; `ApplicationLauncher.launch` normalizes `list`/`tuple` `args`. |
| **F-12** | **MEDIUM** | **FIXED** / **RUNTIME UNVERIFIED** | `apps/backend/app/ai/desktop_automation/file_manager.py:66-73`; `file_plugin.py:36-43` | Denies `.env*`, `bridge_session.json`, `secrets.json`, `id_rsa`, `.pem`, `.key`, `.pfx`, `.p12` and enforces `WorkspaceSecurityGuard.validate_file_access` on reads. |
| **F-13** | **LOW** | **FIXED** / **RUNTIME UNVERIFIED** | `apps/backend/app/agents/software_engineer/testing/utils.py:33-58`; `generator/template_engine.py:29-46` | `run_subprocess_command` blocks `DISALLOWED_SHELLS_AND_INTERPRETERS`, enforces `WorkspaceSecurityGuard` on `cwd`, and sets `shell=False`; FastAPI endpoint templates include `PermissionChecker` deps. |

---

## 3. New Findings & Phase 0.5D Regressions

- **New Critical / High Findings:** **None identified.**
- **Low Hardening Notes:**
  1. **LOW (`BrowserController` read methods on cold CDP):** `BrowserController.observe_page`, `list_tabs`, and `extract_structured_info` (`apps/backend/app/ai/automation/browser_controller.py:160-175, 323-329, 381-387`) enter `_with_provider_session_grant()`, which allows `ChromeCDPBrowserProvider._ensure_browser_started()` to launch headless Chrome if CDP is not already connected. (Recommend gating `observe_page`/`list_tabs` so grants are issued only if CDP is already running, unless `open_application` approval is provided — minor targeted tweak; non-blocking for runtime verification.)
  2. **LOW (Win32 minor hygiene in `win32_api_wrapper.py`):** In `clipboard_set` (`win32_api_wrapper.py:768-776`), `kernel32.GlobalFree(h_mem)` is not called on `SetClipboardData` failure; `is_process_elevated` name lookup (`L833-842`) checks processes with visible windows only (numeric PIDs work for all processes).
- **Expected Compatibility / Test Regressions from Security Hardening:**
  1. Existing legacy tests in `apps/backend/tests/test_plugin_engine.py` (`test_browser_plugin_capabilities`, `test_desktop_plugin_capabilities`, `test_email_plugin_capabilities`, `test_gateway_plugin_apis`) and `apps/backend/tests/test_execution_runtime.py::test_mission_execution` execute sensitive operations without `ServerApprovalManager` tokens and are expected to fail closed until updated to mint test approvals.
  2. `WindowsNativeHelper` requires `python` (`win32_api_wrapper.py`) cleanly available; if absent, Native Bridge desktop methods fail closed rather than falling back to `Add-Type`.

---

## 4. Remaining Runtime Verification Requirements

Before Phase 0 can be marked complete, controlled Windows 11 runtime execution must verify:
1. Backend & frontend suites/linters/typechecks (`pytest`, `mypy`/`ruff`, `tsc --noEmit`, `eslint`, `vite build`), updating pre-Phase-0 legacy plugin/execution tests to provide real `ServerApprovalManager` tokens.
2. Live Windows 11 execution under active Defender & Smart App Control: `Win32ApiWrapper` ctypes screenshot (`BitBlt`/`GetDIBits`), window focus/state/close, `SendInput`, and `NativeBridgeServer` `:3001` Python helper calls (`zero PowerShell/Add-Type CodeIntegrity blocks`).
3. Live API/security integration tests: mission owner vs. non-owner `403`, admin approve -> admin `POST /resume` -> `CONSUMED` transition, `BranchingEngine` AST payload rejection, `CodeContextManager` `rg --pre` blocking, and `CodeExecutor` `--add-noqa`/`--pastebin`/`--html-report` blocking.

---

## 5. Final Go / No-Go Decision

- **Verdict:** **CONDITIONAL PASS** — **Authorized to proceed to controlled Windows 11 runtime verification.**
- **Phase 0 Status:** **NOT COMPLETE** until runtime verification passes (and any desired follow-up for `isolated_tts_worker.py` COM migration once dependency installation is permitted).
