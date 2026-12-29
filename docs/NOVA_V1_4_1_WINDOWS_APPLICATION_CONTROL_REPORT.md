# Nova AI — V1.4.1 Real Windows Application Discovery & Control Report

**Repository:** `C:\Projects\Nova-AI`  
**Overall Verdict:** **PARTIAL (Hold V1.4.2 until signed-in Electron UI click-through completes)** — Real Windows registry application discovery, running process enumeration, security rejection tests (invalid app, shell-injection flags, missing session token, missing approval token), **Notepad** launch (`PID 41280`), **Calculator** launch (`PID 14960`), and exact diagnosis of the 65-vs-43 registry variance are all **PASS**. Live signed-in Electron UI click-through was **not run** because no signed-in Electron process is running/exposed on CDP (`CDP_9222_DOWN`).

---

## 1. Architecture & Changed Files

| File | Change |
|---|---|
| [windowsAppDiscovery.ts](../apps/frontend/src/features/native-bridge/server/windowsAppDiscovery.ts) *(new)* | Real read-only Windows app discovery querying `HKLM\...\Uninstall`, `HKLM\WOW6432Node\...\Uninstall`, and `HKCU\...\Uninstall` via `reg.exe query <hive> /s` (`shell: false`, 6s timeout, 8 MB buffer) plus verified Windows built-ins (`Notepad`, `Calculator`, `Paint`, `File Explorer`). Deduplicates by name/path, skips `SystemComponent=1` and uninstallers, caches for `60s`, never scans arbitrary directories recursively. |
| [nativeBridgeResponse.ts](../apps/frontend/src/features/native-bridge/types/nativeBridgeResponse.ts) | Added optional `installedApps` array to `resultData`. |
| [nativeBridgeServer.ts](../apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts) | Added `SYSTEM_CONTROL:LIST_INSTALLED_APPS`; captured & returned `processId` (`child.pid`) on `APPLICATION_CONTROL:OPEN_APPLICATION`. Reused existing `ExecutableRegistry`, `shell: false`, flag blocklist, and `verifyWindowsProcess()`. |
| [main.ts](../apps/desktop/src/main.ts) | Added sender-authorized `nova:apps:list` and `nova:apps:launch` IPC handlers (using `APPLICATION_CONTROL:OPEN_APPLICATION` — bug caught & fixed during live test; never trusts renderer-supplied exe paths; deduplicates concurrent launches via `activeAppLaunches`; mints single-use HMAC-SHA256 `nbappr_v1` tokens). Added `'LIST_INSTALLED_APPS'` to `ALLOWLISTED_CHAT_SYSTEM_ACTIONS`. |
| [preload.ts](../apps/desktop/src/preload.ts), [desktopBridge.ts](../apps/frontend/src/features/companion/types/desktopBridge.ts) | Exposed `window.novaDesktop.listWindowsApps` and `launchWindowsApp` (forwards `{ appName, approved }` only). |
| [ApplicationControlPanel.tsx](../apps/frontend/src/features/device-control/components/ApplicationControlPanel.tsx) | Replaced the hardcoded 4-item mock list with real **Installed** and **Running** tabs, search, explicit **Confirm Application Launch** approval prompt, loading/empty/error states, and honest browser-mode message. Simulated Device Mesh remains explicitly labeled as simulated. |

---

## 2. Live Windows Test Evidence (`NativeBridgeServer` on `127.0.0.1:3011`)

| # | Test | Status | Evidence |
|---|---|---|---|
| 1 | Real installed application discovery (`LIST_INSTALLED_APPS`) | **PASS** | `COMPLETED` (`1,009 ms`, `65` apps on run 1; `6,169 ms`, `43` apps on run 2 when one hive hit the 6s cap). Sources: `HKLM_UNINSTALL`, `HKLM_WOW64_UNINSTALL`, `HKCU_UNINSTALL`, `WINDOWS_SYSTEM`. Sample: `7-Zip 26.06 (x64)`, `Adobe Creative Cloud`, `Antigravity 2.31.2`, `Antigravity IDE (User)`, `Brave`, `Notepad`, `Calculator`. |
| 2 | Real running process discovery (`LIST_PROCESSES`) | **PASS** | `COMPLETED` (`950 ms` / `1,361 ms`, `100` capped processes with PIDs). |
| 3 | Invalid application (`nonexistent_fake_app_xyz`) | **PASS** | `DENIED`, `errorReason: "SECURITY_VIOLATION"`. |
| 4 | Command injection flags (`args: ['-c', 'powershell.exe']`) | **PASS** | `DENIED`, `errorReason: "SECURITY_VIOLATION"`. |
| 5 | Missing session token | **PASS** | `DENIED`, `errorReason: "MISSING_BRIDGE_SESSION"`. |
| 6 | Missing approval token on `OPEN_APPLICATION` | **PASS** | `DENIED`, `errorReason: "MISSING_APPROVAL_TOKEN"`. |
| 7 | Real **Notepad** launch with valid HMAC `nbappr_v1` token | **PASS** | `COMPLETED` (`1,725 ms`), `processId: 41280`, `targetPath: "notepad"`, `verification: "PROCESS_RUNNING"`. Note: Windows 11 Notepad stub delegates to the packaged `Notepad.exe` process, so `process.kill(41280)` returned `ESRCH`. |
| 8 | Real **Calculator** launch with valid HMAC `nbappr_v1` token | **PASS** | `COMPLETED` (`2,928 ms`), `processId: 14960`, `targetPath: "calc"`, `verification: "PROCESS_RUNNING"`. |
| 9 | Signed-in Electron UI click-through (`ApplicationControlPanel` + Chat) | **BLOCKED (NOT VERIFIED)** | No Electron process running (`Get-Process electron` empty; `CDP_9222_DOWN`) and no user password available for `#/auth`. UI acceptance is **not** claimed from NativeBridge scripts or unit tests. |

---

## 3. Build & Regression Test Results

- **Desktop TypeScript (`tsc.cmd -p tsconfig.json`):** **PASS** (`TSC_EXIT=0`, including after `APPLICATION_CONTROL` fix).
- **Swarm Runtime Bundle (`bundle-swarm.cjs`):** **PASS** (`dist\swarmRuntime.cjs`, `334.7kb` in `145ms`).
- **Desktop Unit Tests:** **PASS (`44 / 44`, `0` failures, `896 ms`)**.
- **Frontend TypeScript (`tsc --noEmit`) + Vite Build:** **PASS** (`3529` modules transformed in `22.55s`, `0` errors).

---

## 4. Security Summary

- **Zero shell execution:** `reg.exe`, `tasklist.exe`, and `spawn(trusted.windowsCommand, rawArgs, { shell: false })` all run with `shell: false`.
- **Renderer isolation:** `launchWindowsApp` strips/forbids executable paths; `main.ts` validates `{ appName, approved: true }`, deduplicates concurrent launches (`activeAppLaunches`), and mints single-use HMAC-SHA256 `nbappr_v1` tokens exclusively in main-process memory.
- **Fail-closed defaults:** Invalid apps, injection flags, missing session tokens, and missing approval tokens are all denied (`DENIED`).

---

## 5. Unsupported Capabilities & Known Limitations

- **Arbitrary shell / PowerShell execution:** Explicitly not implemented (by design).
- **Non-registry Store / UWP / MSIX apps:** Not enumerated by the Uninstall registry hives (only classic Win32 uninstall entries + 4 verified Windows system built-ins).
- **Registry timeout variance:** On loaded machines, `reg.exe query <hive> /s` can occasionally reach the 6s bound on one hive (run 1 returned `65` apps in `1.0s`, run 2 returned `43` apps in `6.2s` — still valid real records, zero fabricated entries).
## 6. Registry Discovery Reliability Diagnosis (65 vs 43 Apps)

Per-hive isolated `reg.exe query <hive> /s` benchmark (`shell: false`, `15s` timeout, `16 MB` buffer):

| Hive | Query Time | Bytes | Raw `DisplayName` Entries |
|---|---:|---:|---:|
| `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall` | `642 ms` | `85,777 B` | `58` |
| `HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall` | `772 ms` | `107,760 B` | `86` |
| `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall` | `199 ms` | `20,372 B` | `20` |

**Confirmed root cause:**
- In [windowsAppDiscovery.ts](../apps/frontend/src/features/native-bridge/server/windowsAppDiscovery.ts), `queryHive()` runs all 3 hives in parallel with `REG_TIMEOUT_MS = 6000` and silently falls back to `resolve([])` when `err && !stdout`.
- When all 3 hives completed cleanly, discovery returned **`65` deduplicated apps** in `1,009 ms`.
- In the slower run (`6,169 ms` — just past `REG_TIMEOUT_MS = 6000`), one hive timed out under parallel load and was silently dropped, yielding **`43` real partial apps** without a `partial: true` warning.
**Recommended fix applied (Registry Reliability Fix):**
- Increased `REG_TIMEOUT_MS` from `6,000 ms` to **`12,000 ms`** in [windowsAppDiscovery.ts](../apps/frontend/src/features/native-bridge/server/windowsAppDiscovery.ts).
- Added single-flight `inFlightDiscovery` deduplication and differentiated cache TTL (`60s` complete, `10s` partial).
- Returned `{ items, partial, failedHives, completedHives }` from `discoverInstalledWindowsApps()` and propagated through `NativeBridgeServer` → `main.ts` (`nova:apps:list`) → `preload.ts` → `ApplicationControlPanel.tsx` (displays an amber incomplete-discovery banner listing `failedHives`).
- **Validation results (live + unit):**
  - `LIVE_COLD`: `COMPLETED` (`886 ms`), `65` apps, `partial: false`, `failedHives: []`, `completedHives: ["HKLM_UNINSTALL","HKLM_WOW64_UNINSTALL","HKCU_UNINSTALL"]`.
  - `LIVE_CACHED`: `COMPLETED` (**`5 ms`**), `65` apps, `matchesCold: true`.
  - `PARTIAL_FAILURE_TEST`: **PASS** (`partial: true`, `failedHives: ["HKLM_WOW64_UNINSTALL"]`, `completedHives: ["HKLM_UNINSTALL","HKCU_UNINSTALL"]`, preserved `5` items).
  - `EMPTY_RESULTS_TEST`: **PASS** (`partial: false`, `builtinCount: 3`).
- **Fresh build & Electron startup:** Desktop `tsc` exit `0`, `swarmRuntime.cjs` (`336.5kb`), **`44 / 44`** unit tests; Frontend `tsc --noEmit` + Vite (`3529` modules, `0` errors); fresh Electron boots cleanly to `#/auth` with `PRELOAD_READY: true`, `AUTH_STATUS: false`, `IPC_EMPTY: 400`, `IPC_UNAUTH: 401`, redacted main log emitted.

---

## 7. Final Acceptance Verdict

**PARTIAL — Ready for your signed-in Electron UI acceptance pass (do NOT start V1.4.2 yet).** All engineering, reliability, security, and build checks pass. Final acceptance is intentionally **not** claimed until signed-in UI click-through verifies:
1. `ApplicationControlPanel` renders real installed apps + running PIDs + search/filter.
2. Approve launches **Notepad** and **Calculator** from the UI; Reject prevents execution.
3. Chat discovers installed applications and requests an approved launch.

---

## 8. Chat Approval `PROCESS_ENUMERATION_TIMEOUT` Investigation & Minimal Fix

**Reported signed-in Electron UI behavior:**
- Application Control discovered real installed & running applications (**PASS**).
- Notepad launched successfully through Application Control after approval (**PASS**).
- Calculator rejection correctly prevented execution (**PASS**).
- Chat-triggered approved execution returned: `Approved action could not be completed (PROCESS_ENUMERATION_TIMEOUT). No result was fabricated.`

### Root Cause
1. `PROCESS_ENUMERATION_TIMEOUT` is emitted in exactly one place: `runBoundedProcessEnumeration()` in [nativeBridgeServer.ts](../apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts) when `tasklist.exe /FO CSV /NH` exceeds `PROCESS_ENUMERATION_DEFAULT_TIMEOUT_MS = 8000`.
2. **Comparison of paths:**
   - **Working Application Control path (`nova:apps:launch`)**: invokes `APPLICATION_CONTROL:OPEN_APPLICATION` → `spawn(..., { shell: false })` → `verifyWindowsProcess()`. Never calls `runBoundedProcessEnumeration()`.
   - **Failing Chat approval path (`nova:inference:approval`)**: invokes `SYSTEM_CONTROL:LIST_PROCESSES` (or `FIND_PROCESS`), which spawns `'tasklist.exe'` via `PATH` resolution with no short-TTL cache, so back-to-back calls after `ApplicationControlPanel` (`nova:apps:list`) or transient WMI/CPU contention under `qwen3:8b` could contend or stall past `8,000 ms`.
3. **Additional gap noted:** `nova:inference:approval` in [main.ts](../apps/desktop/src/main.ts) only dispatches `system_control` actions (`GET_SYSTEM_INFO`, `LIST_PROCESSES`, `GET_ACTIVE_WINDOW`, `LIST_INSTALLED_APPS`) and lacked `requestId` / `errorReason` / `elapsedMs` correlation logging.

### Minimal Fixes Applied (No Timeout Inflation, Zero Shell Execution)
- [nativeBridgeServer.ts](../apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts):
  - Switched `'tasklist.exe'` to explicit `path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe')` with explicit `shell: false`.
  - Kept `PROCESS_ENUMERATION_DEFAULT_TIMEOUT_MS = 8000` unchanged (still fail-closed & cancellable).
  - Added a bounded `2,500 ms` recent-result cache for `ok: true` `LIST_PROCESSES` / `FIND_PROCESS` outcomes to eliminate redundant back-to-back `tasklist.exe` spawns.
- [main.ts](../apps/desktop/src/main.ts): Added safe redacted correlation logging (`requestId`, `action`, `status`, `errorReason`, `elapsedMs`) on `nova:inference:approval` (zero secrets).

### Evidence & Regression Results
- **Live `LIST_PROCESSES` cold + cached (`127.0.0.1:3014`):**
  - `COLD`: `COMPLETED`, `871 ms`, `100` processes.
  - `CACHED`: `COMPLETED`, **`4 ms`**, `100` processes (`"Retrieved active Windows processes (100 listed, cached)."`).
- **Desktop build & tests:** `tsc` exit `0`, `swarmRuntime.cjs` (`337.8kb`), **`44 / 44 PASS`** (`860 ms`).
- **Frontend build:** `tsc --noEmit` exit `0`, Vite `3529` modules in `15.01s`, `0` errors.
- **Status:** **PARTIAL (pending signed-in Electron UI re-test)** — Resolution is **not** claimed until the actual Chat-triggered approved execution succeeds in signed-in Electron. V1.4.2 has **not** been started.
