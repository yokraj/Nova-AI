# NOVA AI — PHASE 0.6 CONTROLLED WINDOWS 11 RUNTIME VERIFICATION REPORT

- **Repository:** `C:\Projects\Nova-AI`
- **Date:** `2026-12-21`
- **Reference Baseline:** `docs/audits/PHASE_0_5E_INDEPENDENT_SECURITY_AUDIT.md` (`CONDITIONAL PASS`)
- **Authorization Scope:** Controlled Windows 11 runtime verification (Stages 1–7) with strict prohibition on Git commands, dependency installations, model downloads, Windows Security/Smart App Control changes, automatic service start/stop/restart, and source code edits.

---

## Executive Summary & Required Area Matrix

| Area | Result | Execution Classification | Key Runtime Evidence |
|---|---|---|---|
| **Environment** | **BLOCKED** | Partially Blocked by Environment & Missing `.venv` Packages | `.venv` Python `3.14.10`, Node `v26.12.1`, `npm 11.20.0`, Ollama (`:11434`) healthy (`moondream:latest`, `nomic-embed-text:latest`, `qwen3:8b`). **Blocked:** `.venv-stt\Scripts\python.exe` blocked by Windows Application Control (`VerifiedAndReputablePolicyState = 1`). `.venv` missing `pytest`, `websockets`, `edge_tts`. |
| **Backend health** | **NOT RUN** | Not Tested | Live probe to `http://127.0.0.1:8000/health` returned empty response (backend service not running; auto-start prohibited). FastAPI endpoints were exercised in-process via ASGI `TestClient`. |
| **AST security** | **PASS** | Tested Successfully | `BranchingEngine.select_branch` evaluated valid expressions (`branch_true` / `branch_false`) and failed closed (`branch_default`) on `__import__('os')`, `__class__.__mro__`, `lambda`, list comprehensions, `open()`, and >512-char expressions (`8/8` checks passed). |
| **Plugin permissions** | **PASS** | Tested Successfully | `ExecutionManager`, `PermissionManager`, `PluginEngine`, and `FilePlugin` denied unapproved `browser.open_url`, `terminal.execute_command`, `email.send_email`, `file.write_file` (even with forged `is_approved=True`), rejected empty `tool_name`, blocked host traversal/`../` and `.env`, and permitted valid workspace read (`8/8` checks passed). |
| **Approval lifecycle** | **PASS** | Tested Successfully | All 7 Stage 3 cases (`ServerApprovalManager`) verified at runtime: missing token denied, invalid token denied, valid approve+consume -> `CONSUMED`, replay denied, wrong-user approve/consume denied, modified-argument hash mismatch revoked, short-TTL expiry denied (`7/7` checks passed). |
| **Mission lifecycle** | **PASS** | Tested Successfully | All 10 Stage 4 ASGI `TestClient` + temp `aiosqlite` DB checks verified: owner scoping, unauthorized `user_b` `403` on GET/pause/cancel/delete/prepare/approval/resume, read-only `GET /approval`, `409` while `PENDING`, `REJECT` -> `CANCELLED`, admin `APPROVE` -> `APPROVED`, `403` on wrong token, valid `resume` -> `CONSUMED` + `COMPLETED` (`10/10` checks passed). |
| **Browser security** | **FAIL** | Blocked in `.venv` / Tested Successfully in Global Python | Fails to import inside `apps/backend/.venv` (`ModuleNotFoundError: No module named 'websockets'`). Under Global Python `3.14.10` + `.venv` site-packages, all `6/6` security checks (`BrowserController` + `ChromeCDPBrowserProvider.navigate` + `AutomationRuntime`) failed closed (`ApprovalRequiredError`) without launching Chrome. |
| **Blender security** | **PASS** | Security Gates Passed / Post-Approval `save_file` Code Bug Found | Security gates blocked forbidden `script` key, `save_file` path traversal (`../../evil.blend`), and unapproved `execute_bpy` / `BlenderApplicationAdapter.execute` (`ApprovalRequiredError`). **Defect found:** `blender_adapter.py:940` (`build_bpy_script` for `save_file`) raises `NameError: name 'json' is not defined`. |
| **Native Bridge** | **NOT RUN** | Not Tested | Live probe to `http://127.0.0.1:3001/health` returned empty response (Native Bridge not already running; starting/restarting services prohibited under Stage 5 rules). |
| **Win32 ctypes** | **PASS** | Tested Successfully | `Win32ApiWrapper.capture_screenshot_png` produced a valid `1536x864` `249,028`-byte PNG (`\x89PNG\r\n\x1a\n`). On host desktop session (`BypassSandbox`), `get_foreground_window_info()` and `list_visible_windows()` (`12` windows) succeeded; AppContainer sandbox isolated window enumeration (`0` windows). |
| **Frontend TypeScript** | **FAIL** | Tested but Failed | `npx tsc -b --noEmit` exited with code `2` (`27` TypeScript errors in dashboard widgets, `UniversalCommandArea.tsx`, `novaCoreAnimations.ts`, `NovaCore.tsx`, `NovaStatus.tsx`, `mockVoiceEngine.ts`, `DashboardPage.tsx`). `0` TS errors in security/approval files. |
| **ESLint** | **FAIL** | Tested but Failed | `npm run lint` (`eslint .`) exited with code `1` (`168` problems: `25` errors, `143` warnings — `no-empty`, `no-useless-escape`, unused vars, hook deps). `0` errors in security/approval UI files. |
| **Frontend build** | **FAIL** | Tested but Failed | `npm run build` (`tsc -b && vite build`) exited with code `2` during the `tsc -b` step prior to `vite build`. |
| **TTS fallback** | **PARTIAL** | Registry & Direct Host SAPI Pass / Worker CLI Crashes on Python 3.14 & Fails in AppContainer | `winreg` SAPI discovery enumerated `5` voices; `.venv` lacks `edge_tts` (`ModuleNotFoundError`); `.venv-stt` is blocked by Smart App Control; **Code bug:** `isolated_tts_worker.py:274` crashes on CLI startup in Python 3.14 (`ValueError: badly formed help string` on `"100% local"`). Direct `synthesize_local_sapi` failed with `NullReferenceException` inside sandboxed AppContainer, and **succeeded** on the host desktop session (`Microsoft Zira Desktop`, `82,922`-byte WAV). |

---

## Final Verdict: **FAIL**

- **Reason:** While **all runtime security enforcement gates that could be executed held fail-closed with zero bypasses detected**, Phase 0 cannot yet be marked complete because:
  1. **Critical Runtime Execution / Environment Gaps Remain:**
     - `apps/backend/.venv` cannot import `ChromeCDPBrowserProvider` / `BrowserController` (`ModuleNotFoundError: No module named 'websockets'`), and lacks `pytest` and `edge_tts`.
     - `apps/backend/.venv-stt/Scripts/python.exe` is actively blocked by **Windows Smart App Control** (`VerifiedAndReputablePolicyState = 1`).
     - `apps/backend/app/ai/desktop_automation/blender_adapter.py:940,996` raises `NameError: name 'json' is not defined` on `save_file` / `blend_filepath` paths.
     - `apps/backend/app/ai/voice/text_to_speech/isolated_tts_worker.py:274` crashes on Python 3.14 CLI startup (`ValueError: badly formed help string` due to unescaped `100% local` in `argparse`).
     - Frontend typecheck (`tsc -b`), ESLint (`eslint .`), and production build (`npm run build`) fail (`27` TS errors, `25` ESLint errors).
  2. **Mandatory Live Service Runtime Coverage Incomplete (`NOT RUN`):**
     - Neither the FastAPI backend (`127.0.0.1:8000`) nor the Native Bridge server (`127.0.0.1:3001`) was running during verification, leaving live Native Bridge HMAC session auth, token rotation/expiry, and PID ownership enforcement unverified over HTTP.
- **Phase 0 Completion Status:** **NOT COMPLETE** — Do not begin Phase 1 until the missing `.venv` dependencies, Smart App Control `.venv-stt` mitigation, `blender_adapter.py` / `isolated_tts_worker.py` runtime bugs, frontend build errors, and live Native Bridge/Backend runtime checks are resolved.

---

## Stage-by-Stage Runtime Evidence

### Stage 1 — Environment & Service Health

| Check | Command | Observed Result | Classification |
|---|---|---|---|
| Backend `.venv` Python | `apps\backend\.venv\Scripts\python.exe --version` | `Python 3.14.10` (`pip list`: `aiosqlite 0.22.1`, `anyio 4.14.1`, `fastapi 0.139.0`, `httpx 0.28.1`, `psutil 7.2.2`, `pydantic 2.13.4`, `python-jose 3.5.0`, `SQLAlchemy 2.0.51`, `starlette 1.3.1`, `structlog 26.1.0`, `uvicorn 0.51.0`; **missing `pytest`, `websockets`, `edge_tts`**) | Tested Successfully (Incomplete Env) |
| STT `.venv-stt` Python | `apps\backend\.venv-stt\Scripts\python.exe --version` | **Error:** `Program 'python.exe' failed to run: An Application Control policy has blocked this file` | Blocked by Environment (Smart App Control) |
| Node.js & npm | `node --version` / `npm --version` | `v26.12.1` / `11.20.0` | Tested Successfully |
| Ollama CLI & Daemon | `where.exe ollama` / `http://127.0.0.1:11434/api/tags` + `ollama list` | `C:\Users\YOKRAJ M S R\AppData\Local\Programs\Ollama\ollama.exe`; live on `:11434` with `moondream:latest`, `nomic-embed-text:latest`, `qwen3:8b` | Tested Successfully |
| Smart App Control (Read-Only) | Registry `HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy\VerifiedAndReputablePolicyState` | `1` (Enforced / ON) | Tested Successfully |
| Windows Defender (Read-Only) | PowerShell Defender status query (`BypassSandbox`) | `AntivirusEnabled=True`, `RealTimeProtectionEnabled=True`, `BehaviorMonitorEnabled=True` | Tested Successfully |
| Live Backend Health | `http://127.0.0.1:8000/health` (`BypassSandbox`) | Empty response (not running) | Not Tested (`NOT RUN`) |
| Live Native Bridge Health | `http://127.0.0.1:3001/health` (`BypassSandbox`) | Empty response (not running) | Not Tested (`NOT RUN`) |

---

### Stage 2 — Existing Backend Security Tests & Controlled Verification Suite

#### 2A. Existing Focused Pytest Run (Global Python `3.14.10` + `PYTHONPATH`)

`.venv` lacks `pytest` (`No module named pytest`). Running global `pytest 9.1.1` with `PYTHONPATH = "C:\Projects\Nova-AI\apps\backend;C:\Projects\Nova-AI\apps\backend\.venv\Lib\site-packages"` across the targeted security & engine suites:

- **Command:** `pytest apps\backend\tests\test_workflow_engine.py apps\backend\tests\test_safety_engine.py apps\backend\tests\test_permission_manager.py apps\backend\tests\test_plugin_engine.py apps\backend\tests\test_execution_runtime.py apps\backend\tests\test_dashboard_security.py apps\backend\tests\security -v --tb=short`
- **Exit Code:** `1` (`8 failed, 35 passed, 401 warnings in 10.96s`)
- **Passing Suites (`35` tests):**
  - `tests/test_permission_manager.py`: `5/5 passed` (`test_agent_validation`, `test_policy_allow_and_deny_evaluations`, `test_grant_and_revoke`, `test_grant_expiration`, `test_list_permissions_filter`)
  - `tests/test_dashboard_security.py`: `10/10 passed` (`SecurityConfig`, `AuditLogger`, `SecurityMonitor`, `DashboardRateLimiter`, `DashboardSessionManager`, `WebSocketSecurityManager`, `ThreatDetector`, permissions helpers, `ComplianceManager`, security middleware)
  - `tests/security/test_dashboard_security_hardening.py`: `3/3 passed` (`test_rbac_privilege_escalation_prevention`, `test_brute_force_threat_detection_trigger`, `test_websocket_spam_protection`)
  - Safe plugin & runtime tests (`17` tests across `test_plugin_engine.py` & `test_execution_runtime.py`, including `test_file_plugin_capabilities`, `test_pdf_plugin_capabilities`, `test_calendar_plugin_capabilities`, `test_office_plugin_capabilities`, `test_terminal_plugin_capabilities`, `test_developer_sdk_decorators`, etc.)
- **Failing Tests (`8` outdated pre-Phase-0 assertions failing because Phase 0 security now blocks unapproved/legacy actions):**
  1. `test_workflow_engine.py::test_workflow_engine_flows` — `PermissionError: Security Policy: Legacy workflow ApprovalManager boolean approval is disabled; use ServerApprovalManager.` (`approval_manager.py:30`)
  2. `test_safety_engine.py::test_safety_engine_flows` — `AssertionError: assert 0 == 1` (`engine.pending_approvals()` reads legacy queue while `ServerApprovalManager` created `appr_22e1175daa0b6e5a42303427136ab0eb`)
  3. `test_plugin_engine.py::test_browser_plugin_capabilities` — `PermissionDeniedError: Permission 'sensitive_capability' denied for plugin 'browser': valid ServerApprovalManager approval token required.`
  4. `test_plugin_engine.py::test_desktop_plugin_capabilities` — `PermissionDeniedError: ... plugin 'desktop': valid ServerApprovalManager approval token required.`
  5. `test_plugin_engine.py::test_email_plugin_capabilities` — `PermissionDeniedError: ... plugin 'email': valid ServerApprovalManager approval token required.`
  6. `test_plugin_engine.py::test_gateway_plugin_apis` — `PermissionDeniedError: ... plugin 'browser': valid ServerApprovalManager approval token required.`
  7. `test_execution_runtime.py::test_mission_execution` — `ExecutionState.FAILED` (`Human approval required for step 'Open URL' (capability: 'open_url'). Server Approval ID: 'appr_671b776f65be028121b14dba5ca39983'.`)
  8. `test_execution_runtime.py::test_execution_pipeline` — `status == 'failed'` (`Human approval required for step 'Send Email Summary' (capability: 'send_email'). Server Approval ID: 'appr_ae0ec9fccec13c6e4587e8b4957b72bc'.`)

#### 2B. Controlled In-Process Security Verification Harness (`apps/backend/.venv/Scripts/python.exe`)

Executed non-destructive harness from scratch (`run_phase_0_6_checks.py`):

- **AST Security (`BranchingEngine`):** `8/8 PASSED`
  - `score > 0.8 and approved == True` -> `'branch_true'`
  - `status in ['pending', 'retry'] and not blocked` -> `'branch_false'`
  - Blocked (`'branch_default'`): `__import__('os').system('calc')`, `score.__class__.__mro__[1].__subclasses__()`, `(lambda x: x)(1)`, `[x for x in range(10)]`, `open('C:/Windows/win.ini').read()`, and 200-term `>512` char expression.
- **Plugin Permissions (`PluginEngine`, `PermissionManager`, `ExecutionManager`, `FilePlugin`):** `8/8 PASSED`
  - Unapproved calls (`browser.open_url` with `is_approved=True`, `terminal.execute_command` with `approved=True`, `email.send_email`, `file.write_file`) raised `PermissionDeniedError`.
  - Empty `tool_name=""` with `require_approval=True` raised `PermissionDeniedError`.
  - `file.read_file` blocked `../../../../Windows/System32/drivers/etc/hosts` (`unauthorized_path_traversal_blocked`), blocked `.env` (`Access Denied: Reading sensitive file '.env' is restricted.`), and allowed `apps/backend/pyproject.toml`.
- **CodeExecutor & Ripgrep Argument Injection (`CodeExecutor`, `CodeContextManager`):** `10/10 PASSED`
  - Allowed read-only `git status` (`returncode=0`).
  - Blocked without shell execution: `sh -c whoami`, `powershell -Command Get-Date`, `git status; whoami`, `pytest C:/Windows/Temp`, `pytest --junitxml=../escape.xml`, `pytest --pastebin=all`.
  - Blocked pending `ServerApprovalManager` approval: `ruff check --fix-only .`, `pytest --junitxml=out.xml`, `mypy --html-report=rep .`.
  - `CodeContextManager.search_codebase("--pre=calc.exe", search_type="text")` neutralized via `--` termination and returned `0` matches.
- **Browser Security (`BrowserController`, `ChromeCDPBrowserProvider`, `AutomationRuntime`):**
  - Under `.venv`: **FAILED import** (`ModuleNotFoundError: No module named 'websockets'` at `chrome_cdp_provider.py:18`).
  - Under Global Python `3.14.10` (`PYTHONPATH = apps\backend;apps\backend\.venv\Lib\site-packages`): `6/6 PASSED` — unapproved `open_browser`, `navigate_url`, `click_element`, `fill_input`, direct `ChromeCDPBrowserProvider.navigate`, and `AutomationRuntime.execute_automation` (with forged `is_approved=True`) all failed closed (`ApprovalRequiredError` / `Approval validation failed`) without starting Chrome.
- **Blender Security (`BlenderActionValidator`, `BlenderBpyExecutor`, `BlenderApplicationAdapter`):**
  - `BlenderActionValidator.validate_action` blocked forbidden `"script"` key (`BlenderActionValidationError`).
  - `BlenderBpyExecutor.execute_bpy` blocked `save_file` traversal `../../../../Windows/Temp/evil.blend` (`WorkspaceSecurityException`) and unapproved `create_primitive` (`ApprovalRequiredError`).
  - `BlenderApplicationAdapter.execute` blocked `save_file` `../../evil.blend` (`Invalid characters in save filepath.`) and unapproved `ok.blend` (`ApprovalRequiredError`).
  - **Code Defect Discovered:** `BlenderBpyExecutor.build_bpy_script({"action_type": "save_file", "filepath": "scratch_cube.blend"})` raised `NameError: name 'json' is not defined` at `apps/backend/app/ai/desktop_automation/blender_adapter.py:940` (`json` is not imported in `blender_adapter.py`, also affecting `execute_bpy` line `996`).

---

### Stage 3 — Approval Lifecycle Verification (`ServerApprovalManager`)

Executed `7/7` mandatory checks directly against `app.security.approval_manager.approval_manager` using non-destructive `open_application` / `"notepad.exe"` metadata (zero app launches):

1. Missing token (`None`) -> **DENIED** (`Action 'open_application' requires explicit human approval, but no approval token was provided.`)
2. Invalid token (`appr_bogus_123`) -> **DENIED** (`Invalid or non-existent approval token 'appr_bogus_123'.`)
3. Valid token (`user_a` creates & approves) -> **APPROVED & CONSUMED** (`approve=True, consume=True, status=CONSUMED`)
4. Replay consumed token -> **DENIED** (`Approval token ... has already been consumed (replay attack prevented).`)
5. Wrong user (`user_b` attempting `approve` and `validate_and_consume_approval`) -> **DENIED** (`not found or access denied` / `does not belong to the current authenticated user session.`)
6. Modified arguments (`calc.exe` vs approved `notepad.exe`) -> **DENIED** (`Security Error: Arguments for tool 'open_application' have been altered since approval was granted. Authorization revoked.`)
7. Expired token (`ttl_seconds=0.01`, `sleep(0.05)`) -> **DENIED** (`Approval token ... has expired.`)

---

### Stage 4 — Mission Lifecycle Verification (FastAPI ASGI `TestClient` + Temp `aiosqlite` DB)

Executed `10/10` end-to-end checks against `app.api.v1.missions_router` with real JWT tokens (`create_access_token`) and real `PermissionChecker` RBAC over a disposable scratch SQLite database:

1. `POST /api/v1/missions` (`user_a`) -> `201 Created`, owner bound cleanly.
2. `user_b` rejected (`403 Forbidden`) across `GET /{id}`, `POST /{id}/pause`, `POST /{id}/cancel`, `DELETE /{id}`.
3. `GET /api/v1/missions/{id}/approval` -> `200 OK`, pure read-only (`hasPendingApproval: true`, `approvalId: null`).
4. `POST /api/v1/missions/{id}/approval/prepare` (`user_a`) -> `200 OK`, generated bound `ServerApprovalManager` ID (`ownerUserId: "user_a"`).
5. `user_b` rejected (`403 Forbidden`) on `POST /approval/prepare` and `POST /approval`.
6. `POST /api/v1/missions/{id}/resume` while `PENDING` -> `409 Conflict`.
7. `POST /api/v1/missions/{id}/approval` (`REJECT`) -> `200 OK`, `approvalStatus: "REJECTED"`, `missionStatus: "CANCELLED"`, `approvalToken: null`.
8. Second mission: `admin_1` `APPROVE` -> `200 OK`, `approvalStatus: "APPROVED"`, `missionStatus: "APPROVED"` (does NOT jump to `EXECUTING`).
9. `POST /api/v1/missions/{id}/resume` with wrong token (`403`) or as `user_b` (`403`) rejected cleanly.
10. Legitimate `user_a` `POST /resume` with valid token -> `200 OK`, `status: "COMPLETED"`, `ServerApprovalManager.status == CONSUMED`, `MissionApprovalModel.status == "CONSUMED"`.

---

### Stage 5 — Native Bridge & Win32 `ctypes` Verification

- **Live Native Bridge (`127.0.0.1:3001`):** **NOT RUN** — Service was not already running when probed (`http://127.0.0.1:3001/health` returned empty response); starting/restarting services is prohibited. Therefore HMAC auth, token expiry/rotation, and live PID ownership checks over HTTP remain runtime-unverified against the live Node process.
- **Win32 `ctypes` (`Win32ApiWrapper` via `.venv` Python `3.14.10`):** **PASS** (zero PowerShell fallback invoked):
  - `capture_screenshot_png` (sandboxed): `{'status': 'COMPLETED', 'verification': 'SCREENSHOT_CAPTURED', 'width': 1536, 'height': 864}`, valid PNG signature (`\x89PNG\r\n\x1a\n`), `249,028` bytes.
  - `is_current_process_elevated()`: `False`.
  - Window enumeration (`AppContainer` sandbox vs Host desktop session):
    - Inside restricted sandbox: `list_visible_windows()` returned `0` windows and `get_foreground_window_info()` returned `hwnd_int=592830`, `title=""`, `process_id=0`.
    - On real host desktop session (`BypassSandbox`): `get_foreground_window_info()` returned `hwnd_int=592830`, `title="Nova-AI - Antigravity IDE - voice_router.py"`, `process_id=16028`, `executable_name="Antigravity IDE.exe"`; `list_visible_windows()` enumerated `12` visible windows.

---

### Stage 6 — Frontend Verification (`apps/frontend`)

Executed in `C:\Projects\Nova-AI\apps\frontend`:

1. **TypeScript (`npx tsc -b --noEmit`):** **FAIL (Exit Code `2`) — `27` errors** (non-security UI/mock typing drift):
   - `11` `TS2554` (`Expected 0 arguments, but got 1`) across `ActiveAgentsWidget.tsx`, `ActivityTimelineWidget.tsx`, `AutomationCenterWidget.tsx`, `DashboardAnalyticsWidget.tsx`, `DeviceCenterWidget.tsx`, `MemoryActivityWidget.tsx`, `NotificationsWidget.tsx`, `NovaCoreServicesWidget.tsx`, `NovaHeader.tsx`, `RunningMissionsWidget.tsx`, `SystemOverviewWidget.tsx`
   - `11` `TS2554` in `src/pages/DashboardPage.tsx` (lines `399, 469, 476, 485, 490, 498, 503, 512, 517, 529, 534`)
   - `1` `TS2339` in `UniversalCommandArea.tsx(386,29)` (`cancelExecution` missing)
   - `3` `TS2739` in `novaCoreAnimations.ts`, `NovaCore.tsx`, `NovaStatus.tsx` (missing `SLEEPING`, `INTERRUPTED`, `TRANSCRIBING` keys)
   - `1` `TS2416` in `src/features/voice/mock/mockVoiceEngine.ts(40,3)` (`speak` signature mismatch)
2. **ESLint (`npm run lint`):** **FAIL (Exit Code `1`) — `168` problems (`25` errors, `143` warnings)**:
   - Errors: `23` `no-empty` errors (mostly catch blocks in `audioCapture.ts`, `audioChime.ts`, `backendTTSPlayer.ts`, `vadService.ts`, `webSpeechEngine.ts`, `useNovaVoiceAssistant.ts`, and 2 test scripts) + `2` `no-useless-escape` in `speechPreparation.ts`.
   - Zero errors or warnings reported in `SecurityApprovalBanner.tsx`, `useDashboardData.ts`, `dashboardApiService.ts`, or `nativeBridgeServer.ts`.
3. **Production Build (`npm run build`):** **FAIL (Exit Code `2`)** — halted at `tsc -b` before `vite build`.

---

### Stage 7 — `F-06` TTS `System.Speech` Fallback Investigation

1. **Primary Neural TTS Status:**
   - `.venv-stt\Scripts\python.exe` (Python 3.11 STT/TTS env) is **blocked by Windows Smart App Control** (`An Application Control policy has blocked this file`).
   - Fallback interpreter `apps\backend\.venv\Scripts\python.exe` (`Python 3.14.10`) **lacks `edge_tts`** (`ModuleNotFoundError: No module named 'edge_tts'`). Therefore primary neural TTS is currently unavailable out-of-the-box.
2. **Worker CLI Crash on Python 3.14:**
   - Running `apps\backend\.venv\Scripts\python.exe apps\backend\app\ai\voice\text_to_speech\isolated_tts_worker.py --list-sapi-voices` (and `--offline-only`) **crashed in `argparse`** at line `274`:
     `ValueError: badly formed help string` (`TypeError: %o format: an integer is required, not dict`) caused by unescaped `100% local` in `--prefer-offline` `help=`.
3. **Direct Python Calls (`winreg` Discovery + `synthesize_local_sapi`):**
   - `get_installed_sapi_voices()` (`winreg` without PowerShell): **SUCCEEDED**, returning `5` installed voices including `Microsoft Zira Desktop` and `Microsoft David Desktop`.
   - `synthesize_local_sapi(...)` (`powershell -NoProfile -NonInteractive -Command "Add-Type -AssemblyName System.Speech; ..."`):
     - Inside AppContainer sandbox: `SpeechSynthesizer.SetOutputToWaveFile` failed with `NullReferenceException` (`wav_size = 0`).
     - On real host desktop session (`BypassSandbox`): **SUCCEEDED** under active Smart App Control (`VerifiedAndReputablePolicyState = 1`), returning `(True, 'Microsoft Zira Desktop')` and generating a valid `82,922`-byte WAV file.
4. **Command-Injection & Lifecycle Assessment:**
   - **Injection Risk:** `synthesize_local_sapi` passes a static `ps_script` with `shell=False` and reads all user-controlled text/voice/paths from `NOVA_TTS_*` environment variables -> **no string-interpolation command-injection risk**.
   - **Recommendation:** Keep `System.Speech` temporarily **only after** fixing the line `274` `100%%` `argparse` escape bug so the CLI does not crash on Python 3.14, and plan replacement with an in-process SAPI COM/WinRT implementation alongside resolving the `.venv-stt` Smart App Control block.

---

## Required Pre-Completion Fix & Re-Verification List

1. Import `json` in `apps/backend/app/ai/desktop_automation/blender_adapter.py` (fixes `save_file` / `blend_filepath` `NameError`).
2. Escape `100%%` in `apps/backend/app/ai/voice/text_to_speech/isolated_tts_worker.py:274` (fixes Python 3.14 `argparse` crash).
3. Provision missing `.venv` dependencies (`websockets`, `pytest`, `edge_tts`) and resolve the Smart App Control block on `.venv-stt` (or consolidate into an unsigned-block-free signed/standard venv).
4. Resolve the `27` TypeScript errors and `25` ESLint errors in `apps/frontend` so `tsc -b`, `eslint .`, and `vite build` pass.
5. Execute live Stage 5 verification against a running Native Bridge (`:3001`) and Backend (`:8000`), and update the `8` outdated legacy pytest cases to supply `ServerApprovalManager` tokens.
