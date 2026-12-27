# Nova AI — Phase 0 Windows Compatibility & Security Remediation Report

**Target Repository:** `C:\Projects\Nova-AI`  
**Phase:** Phase 0 — Security & Execution Unification + Windows Compatibility  
**Date:** December 21, 2026  
**Target Workstation:** Windows 11 · AMD Ryzen 5 7235HS · NVIDIA RTX 3050 6GB · 12GB RAM · Ollama (`qwen3:8b`)  
**Verification Method:** Static Source Code Inspection & Read-Only Windows Event Log / Defender Telemetry Inspection  
**Runtime Verification Status:** **NOT EXECUTED** (prohibited under Phase 0 read-only/no-process-start/no-test restrictions; all code changes are **Implemented & Statically Inspected — Runtime Verification Pending**)

---

## 1. Executive Summary

Phase 0 remediated the critical security bypasses, authentication gaps, PowerShell command-injection flaws, wildcard process-termination bugs, incomplete application-launch restrictions, inconsistent filesystem workspace boundaries, and event-loop-blocking synchronous handlers identified during the pre-F2.0.4 readiness audit, while investigating actual Windows 11 security blocking behavior from Defender and Code Integrity logs.

> **Important Security Certification Notice:**  
> Nova AI **must NOT be considered runtime-verified or production-ready** solely on the basis of these code changes. In strict compliance with Phase 0 execution constraints (no tests, no builds, no service start/stop, no Git commands), runtime execution of the remediated flows remains **PENDING**.

---

## 2. Exact Windows Blocking Evidence & Root Cause Analysis

Read-only inspection of Windows 11 security telemetry (`Get-MpComputerStatus`, `Get-MpThreat`, `Get-MpThreatDetection`, `Get-MpPreference`, `HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy`, `Microsoft-Windows-Windows Defender/Operational`, `Microsoft-Windows-CodeIntegrity/Operational`, and `Microsoft-Windows-AppLocker/*`) established the following verified facts:

### 2.1 Active Windows Protections Observed
- **Microsoft Defender Antivirus:** `AMRunningMode = Normal`, `AntivirusEnabled = True`, `RealTimeProtectionEnabled = True`, `BehaviorMonitorEnabled = True`, `IsTamperProtected = True`, `EnableControlledFolderAccess = 0`.
- **Smart App Control (Verified & Reputable Policy):** `VerifiedAndReputablePolicyState = 1` (**On / Enforcing**).
- **AppLocker / Code Integrity Logs:**
  - `Microsoft-Windows-AppLocker/EXE and DLL`: 312 records (no blocks against Nova-AI; only two `8003` audit warnings on `%SYSTEM32%\WERFAULT.EXE`).
  - `Microsoft-Windows-AppLocker/MSI and Script`: 373 records (only `8037`/`8045` allow/details events for signed `.msi` installers such as Office, Copilot, FxSound, GameInputRedist; **0** `8038`/`8039`/`8040` Smart App Control blocks against Nova-AI, `node.exe`, `python.exe`, `pnpm`, `tsx`, or `uvicorn`).
  - `Microsoft-Windows-CodeIntegrity/Operational`: 1,336 records (**0** events blocking Nova-AI, Python, Node, Vite, or Native Bridge; recurring `3033` errors are solely `SecurityHealthService.exe` rejecting unsigned `C:\Program Files\McAfee\wps\1.40.161.1\mc-sec-plugin-x64.dll`, unrelated to Nova).

### 2.2 Exact Defender Block Found Against Project Toolchain
- **Log Source:** `Microsoft-Windows-Windows Defender/Operational` — Event ID `1116` (Detection, `2026-12-08T17:14:44`) and Event ID `1117` (Action `Remove`, `2026-12-08T17:15:12`, Status `0x00000000`), corroborated by `Get-MpThreatDetection` / `Get-MpThreat`.
- **Threat Name / ID:** `Trojan:Win32/SuspExec.SE` (`ThreatID: 2147940952`, Severity `5` / Severe, Category `8` / Trojan, `DidThreatExecute: False`).
- **Exact Flagged Command Line:**
  ```text
  CmdLine:_C:\Program Files\nodejs\node.exe -e
  import(node:child_process).then(({ spawn }) => {
    const p = spawn(pnpm.cmd, [exec, vite, --port, 5183], { shell: true, env: { ...process.env, NO_PROXY: localhost,127.0.0.1,::1 } });
    ...
    setTimeout(() => { try { execSync(taskkill /pid + p.pid + /T /F); } catch {} process.exit(0); }, 9000);
  });
  ```

### 2.3 Root Causes of Windows Blocking & Compatibility Risk
1. **Defender Behavioral Heuristics (`SuspExec.SE`):** Inline script execution (`node.exe -e ...`) combined with `{ shell: true }` spawning `.cmd` wrappers and forceful tree termination (`taskkill /pid ... /T /F`) matched Defender's suspicious-execution heuristic.
2. **Nova's Own High-Risk Execution Patterns:** Prior to Phase 0 remediation:
   - `NativeBridgeServer` launched apps using `exec('start "" "..."')` (invoking `cmd.exe`) and killed processes via `exec('taskkill /F /IM "..."')`.
   - `WindowsNativeHelper` spawned `powershell.exe -NoProfile -NonInteractive -EncodedCommand <base64>` on every mouse, keyboard, clipboard, screenshot, and window call—a pattern frequently flagged by Defender/AMSI.
   - `ApplicationLauncher` mapped VS Code to `code.cmd` before `Code.exe`.
3. **Smart App Control (`VerifiedAndReputablePolicyState = 1`):** Because Smart App Control is actively enforcing on this workstation, any future unsigned compiled binaries (`.exe`/`.dll`) or unsigned `.ps1`/script payloads created dynamically on disk risk being blocked by ConfigCI. Running through already-trusted signed runtimes (`python.exe`, `node.exe`, `powershell.exe`) without `-EncodedCommand`, shell wrappers, or unsigned custom native binaries preserves full Windows Defender and Smart App Control protection without needing exclusions.

---

## 3. Security Vulnerabilities Fixed (Code Implemented, Statically Inspected)

| # | Vulnerability / Gap | Remediation Implemented | Status |
|---|---|---|---|
| 1 | **`ServerApprovalManager` null-`user_id` ownership skip & lack of locking** | Added `threading.RLock()` around `_approvals` mutations; enforced fail-closed identity matching in `approve()`, `reject()`, `verify_approval()`, and `validate_and_consume_approval()`; added `include_all` flag to `list_pending()` (defaulting to `[]` when `user_id` is absent). | Implemented — Statically Inspected (Runtime Pending) |
| 2 | **Unauthenticated execution routes & `DEBUG` auto-admin escalation** | Restricted `rbac.py` and `websocket/authentication.py` local `DEBUG` fallback strictly to loopback clients (`127.0.0.1`, `::1`, `localhost`, `testclient`) with non-privileged `"user"` role (never `"admin"`); changed default `Settings.HOST` from `0.0.0.0` to `127.0.0.1`; gated `/agents/*`, `/missions/*`, `/skills/*`, `/audit/*`, and `/voice/*` compute endpoints with `PermissionChecker`. | Implemented — Statically Inspected (Runtime Pending) |
| 3 | **Public/client approval booleans & conflicting approval contracts** | Removed `is_user_approved` from `AgentExecutionRequest` (`agents_router.py`) and `CodeExecutor.execute_command()` (`code_executor.py`, now backed by `approval_manager`); removed `isApproved` from `NativeBridgeAuthorization`, `ComputerRequest`, `ComputerSecurityPolicy`, `NativeBridgeServer`, `NativeBridgeClient`, and all frontend adapters. | Implemented — Statically Inspected (Runtime Pending) |
| 4 | **Unauthenticated Native Bridge (`127.0.0.1:3001`)** | `NativeBridgeServer` now generates a 256-bit cryptographic `sessionSecret` (or reads `NOVA_BRIDGE_SESSION_SECRET`), writes `%LOCALAPPDATA%\Nova-AI\bridge_session.json` (`0o600`) on `start()`, deletes it on `stop()`, and verifies `X-Nova-Bridge-Token` / `Authorization: Bearer` / `authorization.sessionToken` using `crypto.timingSafeEqual` (returning HTTP `401` on mismatch). Python `NativeBridgeClient` reads the active session file/env token. | Implemented — Statically Inspected (Runtime Pending) |
| 5 | **PowerShell command / subexpression injection & `-EncodedCommand`** | Eliminated all caller string interpolation in `WindowsNativeHelper`, `windowsApplicationDiscovery.ts`, `LocalTTSEngine`, `voice_router.py`, and `isolated_tts_worker.py`. All inputs now pass via `env` (`NOVA_ARG_*`, `NOVA_TTS_*`) into static `-NoProfile -NonInteractive -Command` scripts; removed `-EncodedCommand`. Added parameter checks (`processName`) in `BridgeSecurityGuard`. | Implemented — Statically Inspected (Runtime Pending) |
| 6 | **Wildcard `Stop-Process -Force` in `WINDOW_CLOSE` / `TERMINATE_PROCESS`** | Removed `-like "*...*"` wildcard force-killing in `WindowsNativeHelper.setWindowState('CLOSE')` and `exec('taskkill /F /IM ...')` in `NativeBridgeServer`. Replaced with exact `ProcessName`/`MainWindowTitle`/PID (`> 4`) matching, graceful `CloseMainWindow()` / `execFile('taskkill.exe', ['/IM', exactExe])`, and expanded exact protected-process lists. | Implemented — Statically Inspected (Runtime Pending) |
| 7 | **Incomplete `ApplicationLauncher` & Native Bridge interpreter restrictions** | Updated `ApplicationLauncher` to normalize and check `os.path.basename` / stem before Native Bridge or path lookup; expanded `DISALLOWED_INTERPRETERS` to include `wt`, `terminal`, `windows terminal`, `command prompt`, `python`, `py`, `node`, `deno`, `bun`, `wsl`, `powershell_ise`, `forfiles`, `certutil`, `bitsadmin`, `pcalua`; replaced `code.cmd` with `Code.exe`/`code.exe`; removed `TERMINAL`/`cmd`/`powershell` from Native Bridge `ExecutableRegistry` and `WindowsApplicationDiscovery`. | Implemented — Statically Inspected (Runtime Pending) |
| 8 | **Inconsistent workspace filesystem boundaries** | Confined `PathSecurity` (`pathSecurity.ts`, pure browser-safe TS) to `C:/Projects/Nova-AI` (`NOVA_WORKSPACE_ROOT`) and added `fs.realpathSync` canonicalization + workspace-root/ancestor deletion & move protection in `NativeBridgeServer.handleFileSystemControl()`. | Implemented — Statically Inspected (Runtime Pending) |
| 9 | **Frontend & legacy execution bypasses** | Rewired `useUniversalCommand.ts` to route all commands through FastAPI `POST /api/v1/inference/chat` and server approval endpoints (`/inference/approvals/{id}/approve` and `/reject`), removing direct `AgentRuntime` / `MockExecutionEngine` execution; removed silent file-write fallback in `AgentExecutionEngine.execute_plan()`; sanitized `ChatInferenceResponse.tool_calls` in `InferenceService.execute_chat()`. | Implemented — Statically Inspected (Runtime Pending) |
| 10 | **Event-loop blocking synchronous tools & incomplete schema validation** | Wrapped synchronous tool handlers and verifiers in `UnifiedToolRegistry.execute_tool()` with `asyncio.to_thread(...)`; added `number`, array `items`, and unexpected-parameter rejection to `validate_tool_arguments()`. | Implemented — Statically Inspected (Runtime Pending) |

---

## 4. Files Changed

### Backend (`apps/backend`)
1. `apps/backend/app/core/config.py`
2. `apps/backend/app/security/approval_manager.py`
3. `apps/backend/app/identity/infrastructure/rbac.py`
4. `apps/backend/app/websocket/authentication.py`
5. `apps/backend/app/inference/api.py`
6. `apps/backend/app/inference/service.py`
7. `apps/backend/app/api/v1/agents_router.py`
8. `apps/backend/app/api/v1/missions_router.py`
9. `apps/backend/app/api/v1/skills_router.py`
10. `apps/backend/app/api/v1/audit_router.py`
11. `apps/backend/app/api/v1/voice_router.py`
12. `apps/backend/app/ai/coding/code_executor.py`
13. `apps/backend/app/ai/desktop_automation/application_launcher.py`
14. `apps/backend/app/ai/desktop_automation/native_bridge_client.py`
15. `apps/backend/app/intelligence/unified_tool_registry.py`
16. `apps/backend/app/intelligence/agent_execution_engine.py`
17. `apps/backend/app/ai/voice/tts_engine.py`
18. `apps/backend/app/ai/voice/text_to_speech/isolated_tts_worker.py`

### Native Bridge & Frontend (`apps/frontend`)
19. `apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts`
20. `apps/frontend/src/features/native-bridge/server/windowsNativeHelper.ts`
21. `apps/frontend/src/features/native-bridge/security/executableRegistry.ts`
22. `apps/frontend/src/features/native-bridge/security/bridgeSecurityGuard.ts`
23. `apps/frontend/src/features/native-bridge/services/windowsApplicationDiscovery.ts`
24. `apps/frontend/src/features/native-bridge/types/nativeBridgeRequest.ts`
25. `apps/frontend/src/features/native-bridge/client/nativeBridgeClient.ts`
26. `apps/frontend/src/features/native-bridge/tests/nativeBridgeRuntime.test.ts`
27. `apps/frontend/src/features/native-bridge/tests/realSmokeTest.ts`
28. `apps/frontend/src/features/file-system/security/pathSecurity.ts`
29. `apps/frontend/src/features/universal-command/hooks/useUniversalCommand.ts`
30. `apps/frontend/src/features/conversation/services/realConversationEngine.ts`
31. `apps/frontend/src/features/voice/services/wakeWordDetector.ts`
32. `apps/frontend/src/features/computer-control/types/computerControl.ts`
33. `apps/frontend/src/features/computer-control/security/computerSecurityPolicy.ts`
34. `apps/frontend/src/features/computer-control/orchestrator/computerOrchestrator.ts`
35. `apps/frontend/src/features/computer-control/adapters/windowsWindowAdapter.ts`
36. `apps/frontend/src/features/computer-control/adapters/windowsMouseAdapter.ts`
37. `apps/frontend/src/features/computer-control/adapters/windowsKeyboardAdapter.ts`
38. `apps/frontend/src/features/computer-control/adapters/windowsScreenAdapter.ts`
39. `apps/frontend/src/features/execution-runtime/adapters/windowsApplicationAdapter.ts`
40. `apps/frontend/src/features/execution-runtime/adapters/windowsSystemAdapter.ts`
41. `apps/frontend/src/features/file-system/adapters/windowsFileSystemAdapter.ts`
42. `apps/frontend/src/features/browser/cdp/cdpClient.ts`
43. `apps/frontend/src/features/missions/runtime/stepIdempotencyEngine.ts`
44. `apps/frontend/src/features/vision/providers/screenProvider.ts`
45. `apps/frontend/src/features/vision/providers/localVisionProvider.ts`

### Documentation
46. `docs/audits/PHASE_0_WINDOWS_SECURITY_REMEDIATION_REPORT.md`

---

## 5. Windows Compatibility Status

- **Defender & Smart App Control Preserved:** Zero exclusions, zero policy overrides, and zero security-feature disabling were introduced.
- **Trigger Pattern Eliminated:** Removed `-EncodedCommand`, shell `exec('start "" ...')`, `taskkill /F`, and `code.cmd` wrappers in favor of direct `execFile`/`spawn(..., { shell: false })` and static `-Command` scripts parameterized via environment variables.
- **Runtime Verification Pending:** Live execution under active Defender + Smart App Control (`VerifiedAndReputablePolicyState = 1`) must be verified in an authorized test session before declaring full runtime compatibility.

---

## 6. Remaining Vulnerabilities & Known Limitations

1. **Runtime Verification Pending:** TypeScript compilation (`tsc`), Vite bundling, ESLint, `pytest`, and live Native Bridge / FastAPI / Ollama integration probes have **not** been run.
2. **Legacy Dead/Stub Modules Still Present:** Legacy un-wired modules (`apps/backend/app/ai/desktop_automation/engine.py`, `security_engine.py`'s placeholder `store_credential_encrypted`, `apps/backend/app/ai/automation/application_launcher.py`, `apps/frontend/src/features/ai-runtime/*`) remain in the repo (no longer reachable from `useUniversalCommand`, but not deleted to avoid unrelated refactoring). Also `apps/backend/tests/test_v2_1_desktop_interaction.py:142` and `apps/backend/.env` (`DEBUG=True`, `HOST=0.0.0.0`) require review during test verification.
3. **In-Memory Approval Persistence:** `ServerApprovalManager` remains single-process in-memory (`_approvals` protected by `RLock`); backend restart invalidates pending tokens (fail-closed).
4. **Native Bridge `exec` Usage in Read-Only `tasklist` / `POWER_LOCK`:** `verifyWindowsProcess`, `LIST_PROCESSES`, and `POWER_LOCK` still call `exec` with static literal strings (`tasklist`, `rundll32.exe user32.dll,LockWorkStation`).
5. **Voice Route `settings.DEBUG` Loopback Fallback:** When `apps/backend/.env` has `DEBUG=True`, unauthenticated loopback callers act as the non-admin `user` role rather than receiving `401`; production deployments must set `DEBUG=False`.
6. **Per-Call PowerShell Latency:** `WindowsNativeHelper` still invokes `powershell.exe` per action (now safely via static scripts + env vars), which is safe for Phase 0 security but too slow for real-time Skydive loops (addressed in Phase 1).

---

## 7. Features Still Requiring Implementation (Phases 1–4)

- **Phase 1:** Persistent low-latency Win32/UIA daemon (`SendInput`, `DXGI`/`mss` capture, real Windows UI Automation tree & pattern invocation, real Playwright CDP browser control), replacing per-call PowerShell spawning.
- **Phase 2:** Continuous event-driven screen observer (frame/UIA diff + backpressure), real OCR, `moondream` multimodal integration via Ollama, and visual PII/sensitive-window privacy filtering.
- **Phase 3:** Bidirectional `/ws/realtime` audio/control WebSocket, Silero/streaming VAD, chunked streaming local TTS, immediate mid-flight cancellation across `DynamicToolEngine` / `ProviderRouter`, physical user-input preemption (`GetLastInputInfo`), and real RTX 3050 6GB VRAM / 12GB RAM arbitration in `GPUScheduler`.
- **Phase 4:** Transparent, click-through Windows 11 overlay host (`apps/desktop`) for visual bounding boxes, intent banners, and global emergency stop.
