# Nova AI — Browser Automation Readiness Audit

**Audit Date:** 2026-12-22  
**Repository:** `C:\Projects\Nova-AI`  
**Mode:** Strictly Read-Only Audit (no files modified, no tests/builds/linters/Git/services executed)

---

## 1. Existing Browser Architecture and Relevant File Paths

Nova currently has **two parallel browser stacks** (one real Python CDP stack and one stubbed frontend/Native Bridge CDP stack, plus stubbed legacy desktop-automation browser classes):

1. **Real Python CDP Stack (Backend):**
   - [chrome_cdp_provider.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/automation/providers/chrome_cdp_provider.py) — Launches trusted local Chrome/Edge with `--remote-debugging-port=9222` and communicates over HTTP (`/json/version`, `/json/list`, `/json/new`) and `websockets` CDP.
   - [browser_controller.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/automation/browser_controller.py) — Orchestrates session, navigation, forms, DOM, selectors, cookies, history, and `ServerApprovalManager` checks.
   - Supporting modules in `apps/backend/app/ai/automation/`: `navigation_engine.py`, `tab_manager.py`, `download_manager.py`, `dom_inspector.py`, `form_filler.py`, `javascript_executor.py`, `automation_runtime.py`.
   - [browser_plugin.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/plugins/builtins/browser_plugin.py) — Plugin capabilities (`open_url`, `click_element`, `fill_form`, `take_screenshot`) delegating to `BrowserController`.

2. **Stubbed Legacy / Frontend Stacks:**
   - [apps/backend/app/ai/desktop_automation/playwright_browser_engine.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/desktop_automation/playwright_browser_engine.py) — Stubbed Playwright class (no Playwright import).
   - [apps/backend/app/ai/desktop_automation/browser_controller.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/desktop_automation/browser_controller.py) — Stubbed `open_url` returning static `BrowserTab`.
   - [apps/frontend/src/features/browser/cdp/cdpClient.ts](file:///C:/Projects/Nova-AI/apps/frontend/src/features/browser/cdp/cdpClient.ts) — Frontend CDP wrapper calling Native Bridge `BROWSER_CDP`.
   - [apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts](file:///C:/Projects/Nova-AI/apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts#L1345-L1475) — `handleBrowserCdp()` returns static hardcoded mock responses for all `CDP_*` actions.

---

## 2. Capability Status & Evidence

| Capability | Status | Evidence |
|---|---|---|
| Chrome/Edge executable discovery & CDP launch | **Implemented (Not verified live)** | `ChromeCDPBrowserProvider.find_chrome_executable()` & `_ensure_browser_started()` ([chrome_cdp_provider.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/automation/providers/chrome_cdp_provider.py#L46-L150)) |
| CDP WebSocket command transport | **Implemented (Not verified live)** | `ChromeCDPBrowserProvider._send_cdp()` uses `websockets.connect()` & `httpx` ([chrome_cdp_provider.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/automation/providers/chrome_cdp_provider.py#L152-L171)) |
| URL navigation (`navigate`, `refresh`, `back`, `forward`) | **Partially implemented** | `ChromeCDPBrowserProvider.navigate()` sends `Page.navigate`; `NavigationEngine.navigate()` lacks URL scheme restrictions (allows `file://`) |
| Tab management (create, switch, close, list) | **Partially implemented** | `TabManager` ([tab_manager.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/automation/tab_manager.py)) only tracks an in-memory Python list; not synced with Chrome `/json/list`, `/json/new`, `/json/close` |
| DOM inspection & content extraction | **Implemented (Not verified live)** | `get_page_info()`, `extract_dom()`, `extract_structured_info()` via `Runtime.evaluate` ([chrome_cdp_provider.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/automation/providers/chrome_cdp_provider.py#L204-L745)) |
| Page screenshot capture | **Implemented (Not verified live)** | `ChromeCDPBrowserProvider.screenshot()` calls `Page.captureScreenshot` and constrains output with `WorkspaceSecurityGuard` |
| Form filling, clicking, scrolling | **Implemented (Not verified live)** | `BrowserController` + `ChromeCDPBrowserProvider` (`fill_input`, `submit_form`, `click_element`, `hover`, etc.) |
| Frontend / Native Bridge CDP | **Missing (Stubbed)** | `nativeBridgeServer.ts:1345-1475` returns static mock Google/GitHub data; `cdpClient.ts` sends `sessionToken: ''` and no `approvalToken` |
| Playwright browser engine | **Missing (Stubbed)** | `playwright_browser_engine.py:1-48` returns static dicts without Playwright |
| UnifiedToolRegistry browser tool exposure | **Missing** | `unified_tool_registry.py` registers no browser/CDP tools (`open_url`, `click_element`, `fill_input`, `observe_page`) |
| Safe download interception & storage | **Missing (Stubbed)** | `DownloadManager.handle_download()` ([download_manager.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/automation/download_manager.py#L18-L26)) writes a dummy text string and lacks `WorkspaceSecurityGuard` path validation |
| Live Chrome runtime verification | **Not verified** | No live Chrome/CDP session has been executed in Phase 0 |

---

## 3. Chrome/CDP Connection Readiness

- **Ready in backend code:** `ChromeCDPBrowserProvider` cleanly restricts executable discovery to trusted Windows Chrome/Edge install paths (`C:\Program Files\Google\Chrome`, `Edge`, user AppData Google Chrome), uses an isolated profile (`~/.nova/chrome_dev_profile`), attaches to an existing `:9222` debugger if running, or launches `--headless=new` / headed Chrome.
- **Limitation:** `nativeBridgeServer.ts` does **not** talk to CDP at all (`handleBrowserCdp` is purely mocked), so any frontend call via `CdpClient` is non-functional for real browsing. Backend Python `ChromeCDPBrowserProvider` is the only real CDP path.

---

## 4. Existing Approval and Security Architecture

- **Approval Gates:**
  - `BrowserController` (`browser_controller.py:59-72`) enforces `SecurityEngine.enforce_security_check(..., require_approval=True)` (backed by `ServerApprovalManager`) on mutating actions (`open_browser`, `close_browser`, `navigate_url`, `click_element`, `fill_input`, `clear_input`, `press_key`, `select_option`, `set_checkbox`, `scroll_page`, `take_screenshot`).
  - `ChromeCDPBrowserProvider._ensure_browser_started()` enforces `ServerApprovalManager` unless called inside an active `BrowserController._with_provider_session_grant()` scope.
  - `BrowserPlugin` (`browser_plugin.py`) propagates `context.approval_token` and `context.user_id` into `BrowserController` and validates screenshot paths via `WorkspaceSecurityGuard`.
- **Security Gaps Found:**
  1. **Unrestricted URL schemes:** `NavigationEngine.navigate()` (`navigation_engine.py:16`) permits `file://` and does not block `javascript:`, `chrome://`, or internal network/metadata hosts (`127.0.0.1` except CDP port, `169.254.169.254`, RFC1918).
  2. **Unsafe Download Path:** `DownloadManager.handle_download()` (`download_manager.py:19`) uses `os.path.join(self.download_dir, filename)` without sanitizing `..` / absolute paths or calling `WorkspaceSecurityGuard`.
  3. **Frontend CDP Token Gap:** `CdpClient` (`cdpClient.ts`) initializes `sessionToken: ''` and omits `approvalToken`, so `NativeBridgeClient` / `NativeBridgeServer` reject it (`DENIED`).

---

## 5. Backend and Tool-Execution Dependencies

- Python dependencies `httpx` and `websockets` are imported by `chrome_cdp_provider.py` (runtime Chrome launch has not yet been tested).
- `UnifiedToolRegistry` does **not** currently expose browser/CDP tools to agents/LLM tool calling; agents only reach browser control indirectly via `BrowserPlugin` or `AutomationRuntime`.
- `BrowserController.observe_page()` is read-only and un-gated, whereas `click_element` / `navigate_url` / `fill_input` consume single-use `ServerApprovalManager` tokens per action.

---

## 6. Identified Blockers and Risks

1. **HIGH — Competing Mock Paths:** `nativeBridgeServer.ts` (`handleBrowserCdp`) and `desktop_automation/playwright_browser_engine.py` / `desktop_automation/browser_controller.py` contain mock implementations that mislead callers into thinking browser actions succeeded.
2. **HIGH — Missing URL & Download Security Policy:** `file://` navigation and uncontained download filenames (`download_manager.py`) pose local-file-read and path-traversal risks once real downloads/navigation are enabled.
3. **MEDIUM — Tab Synchronization:** `TabManager` does not query or control real Chrome CDP targets (`/json/list`, `/json/new`, `/json/activate/`, `/json/close/`).
4. **MEDIUM — Agent Tool Gap:** `UnifiedToolRegistry` has no registered browser tools.
5. **MEDIUM — Unverified Runtime:** Real Chrome/Edge CDP startup, WebSocket messaging, and `Page.captureScreenshot` have not been runtime-verified on this Windows 11 host.

---

## 7. Browser Automation v1 Implementation Recommendations

1. **Standardize on `ChromeCDPBrowserProvider` + `BrowserController`** as the single source of truth; deprecate or remove mock `handleBrowserCdp` / `PlaywrightBrowserEngine` stubs (or proxy frontend `CdpClient` through authenticated FastAPI endpoints).
2. **Add strict URL & Download Guards:** Allow only `http://` and `https://` (plus explicit `about:blank` initialization), block `file://`, `javascript:`, `data:`, `chrome://`, and local/SSRF targets unless explicitly allowlisted, and enforce `WorkspaceSecurityGuard` on downloads.
3. **Wire `TabManager` to real CDP targets** (`/json/list`, `/json/new`, `/json/activate/{id}`, `/json/close/{id}`).
4. **Register safe Browser Tools in `UnifiedToolRegistry`** (`browser_navigate`, `browser_observe`, `browser_click`, `browser_fill`, `browser_screenshot`) bound to `ServerApprovalManager` single-use tokens.
5. **Add live Chrome CDP E2E verification** on Windows 11 (headed/headless launch, navigation, DOM extraction, screenshot, approval rejection/acceptance).

---

## 8. Exact Files Likely to Require Modification in v1

- [apps/backend/app/ai/automation/providers/chrome_cdp_provider.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/automation/providers/chrome_cdp_provider.py)
- [apps/backend/app/ai/automation/browser_controller.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/automation/browser_controller.py)
- [apps/backend/app/ai/automation/navigation_engine.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/automation/navigation_engine.py)
- [apps/backend/app/ai/automation/tab_manager.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/automation/tab_manager.py)
- [apps/backend/app/ai/automation/download_manager.py](file:///C:/Projects/Nova-AI/apps/backend/app/ai/automation/download_manager.py)
- [apps/backend/app/intelligence/unified_tool_registry.py](file:///C:/Projects/Nova-AI/apps/backend/app/intelligence/unified_tool_registry.py)
- [apps/frontend/src/features/browser/cdp/cdpClient.ts](file:///C:/Projects/Nova-AI/apps/frontend/src/features/browser/cdp/cdpClient.ts)
- [apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts](file:///C:/Projects/Nova-AI/apps/frontend/src/features/native-bridge/server/nativeBridgeServer.ts)

---

## 9. Final Readiness Recommendation

**Recommendation:** **YES — Nova is ready to begin Browser Automation v1 ONLY AFTER Phase 0.1 runtime verification completes.**  
The core Python CDP engine (`ChromeCDPBrowserProvider` + `BrowserController` + `ServerApprovalManager` integration) is already structurally sound and avoids external cloud/Playwright dependencies, so Browser Automation v1 can focus on hardening URL/download security, syncing real tabs, registering tools in `UnifiedToolRegistry`, and replacing the Native Bridge/frontend CDP stubs.
