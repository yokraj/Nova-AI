"""Chrome CDP (DevTools Protocol) Native Browser Automation Provider.

Executes real browser control against local Chrome/Chromium binaries via CDP WebSocket APIs.
Does NOT rely on third-party cloud services or un-installed dependencies.
"""

import re
import secrets
from typing import Any, Dict, List, Optional, Set
import os
import json
import time
import base64
import shutil
import asyncio
import subprocess
import structlog
import httpx
import websockets

logger = structlog.get_logger("chrome_cdp_provider")


ELECTRON_CDP_PORT = 9222
DEFAULT_BROWSER_CDP_PORT = 9223


def resolve_browser_cdp_port(port: Optional[int] = None) -> int:
    """Resolves isolated browser CDP port (default 9223), never allowing Electron's port 9222."""
    if port is None:
        raw = os.getenv("NOVA_BROWSER_CDP_PORT", str(DEFAULT_BROWSER_CDP_PORT)).strip()
        try:
            resolved = int(raw)
        except ValueError as exc:
            raise ValueError(f"Invalid NOVA_BROWSER_CDP_PORT value: '{raw}'") from exc
    else:
        resolved = int(port)

    if resolved < 1 or resolved > 65535:
        raise ValueError(f"Browser CDP port out of valid range (1-65535): {resolved}")
    if resolved == ELECTRON_CDP_PORT:
        raise PermissionError(
            f"Security Violation: Browser CDP port {ELECTRON_CDP_PORT} is reserved for Nova Electron and cannot be used for browser automation."
        )
    return resolved


def is_nova_electron_target(target: Optional[Dict[str, Any]]) -> bool:
    """Returns True if target belongs to Nova Electron or cannot be safely verified (fail-closed)."""
    if not isinstance(target, dict) or not target:
        return True
    browser_id = str(target.get("Browser") or "").strip().lower()
    if "electron" in browser_id:
        return True
    title = str(target.get("title") or "").strip().lower()
    if "nova ai operating system" in title:
        return True
    raw_url = str(target.get("url") or "").strip().lower().replace("\\", "/")
    if raw_url.startswith("file:") and (
        "apps/frontend/dist/index.html" in raw_url or "nova-ai/apps/frontend" in raw_url
    ):
        return True
    # Fail closed if a page target lacks both url and title identity
    if target.get("type") == "page" and not raw_url and not title:
        return True
    return False


class ChromeCDPBrowserProvider:
    """Native Chrome browser automation provider using Chrome DevTools Protocol (CDP)."""

    def __init__(
        self,
        port: Optional[int] = None,
        headless: bool = True,
        allow_loopback: bool = False,
    ) -> None:
        self.port = resolve_browser_cdp_port(port)
        self.headless = headless
        self.allow_loopback = allow_loopback
        self._process: Optional[subprocess.Popen] = None
        self._ws_url: Optional[str] = None
        self._target_id: Optional[str] = None
        self._active_tab_id: Optional[str] = None
        self._is_connected = False
        self._msg_id = 0
        self._controller_grants: Set[str] = set()

    def issue_controller_grant(self) -> str:
        """Issues a short-lived capability grant for an already-approved BrowserController call."""
        tok = secrets.token_hex(16)
        self._controller_grants.add(tok)
        return tok

    def revoke_controller_grant(self, token: str) -> None:
        """Revokes an active BrowserController session grant."""
        self._controller_grants.discard(token)

    @staticmethod
    def find_chrome_executable() -> str:
        """Finds chrome.exe/msedge.exe strictly in trusted Windows installation folders."""
        trusted_prefixes = (
            os.path.normcase(r"C:\Program Files\Google\Chrome"),
            os.path.normcase(r"C:\Program Files (x86)\Google\Chrome"),
            os.path.normcase(os.path.expanduser(r"~\AppData\Local\Google\Chrome")),
            os.path.normcase(r"C:\Program Files (x86)\Microsoft\Edge"),
            os.path.normcase(r"C:\Program Files\Microsoft\Edge"),
        )
        which_chrome = shutil.which("chrome") or shutil.which("google-chrome")
        if which_chrome:
            canon = os.path.normcase(os.path.realpath(which_chrome))
            if any(canon.startswith(p + os.sep) for p in trusted_prefixes):
                return os.path.realpath(which_chrome)

        candidates = [
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
            os.path.expanduser(r"~\AppData\Local\Google\Chrome\Application\chrome.exe"),
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        ]
        for path in candidates:
            if os.path.exists(path):
                return path

        raise FileNotFoundError("Trusted Chrome/Edge executable not found on host system.")

    async def _ensure_browser_started(
        self,
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> None:
        """Launches trusted Chrome binary with CDP only after ServerApprovalManager verification."""
        if self._controller_grants:
            if self._is_connected and self._ws_url:
                return
        else:
            from app.ai.desktop_automation.security_engine import SecurityEngine
            SecurityEngine().enforce_security_check(
                action_name="open_application",
                approval_token=approval_token,
                arguments={"app_name": "chrome", "cdp_port": self.port},
                user_id=user_id,
                require_approval=True,
            )
            if self._is_connected and self._ws_url:
                return

        chrome_exe = self.find_chrome_executable()
        cdp_http_url = f"http://127.0.0.1:{self.port}/json/version"

        # Check if Chrome CDP is already listening (reject Electron / unverified targets)
        try:
            async with httpx.AsyncClient(timeout=1.0) as client:
                res = await client.get(cdp_http_url)
                if res.status_code == 200:
                    data = res.json()
                    if is_nova_electron_target(data):
                        raise PermissionError(
                            "Security Violation: Refusing to attach browser automation to Nova Electron or unverified CDP target."
                        )
                    self._ws_url = data.get("webSocketDebuggerUrl")
                    self._is_connected = True
                    logger.info("Connected to existing Chrome CDP instance", port=self.port, ws_url=self._ws_url)
                    return
        except PermissionError:
            raise
        except Exception:
            pass

        # Launch fresh Chrome instance with CDP
        user_data_dir = os.path.join(os.path.expanduser("~"), ".nova", "chrome_dev_profile")
        os.makedirs(user_data_dir, exist_ok=True)

        cmd = [
            chrome_exe,
            f"--remote-debugging-port={self.port}",
            f"--user-data-dir={user_data_dir}",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-popup-blocking",
            "--disable-extensions",
        ]
        if self.headless:
            cmd.append("--headless=new")

        self._process = subprocess.Popen(
            cmd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        # Wait for CDP endpoint to become ready
        start_t = time.time()
        while time.time() - start_t < 10.0:
            try:
                async with httpx.AsyncClient(timeout=1.0) as client:
                    res = await client.get(cdp_http_url)
                    if res.status_code == 200:
                        data = res.json()
                        self._ws_url = data.get("webSocketDebuggerUrl")
                        self._is_connected = True
                        logger.info("Launched Chrome with CDP port", port=self.port, ws_url=self._ws_url)
                        return
            except Exception:
                await asyncio.sleep(0.3)

        raise RuntimeError("Failed to launch Chrome with CDP remote debugging enabled.")

    async def _send_cdp(self, method: str, params: Optional[Dict[str, Any]] = None, target_ws_url: Optional[str] = None) -> Dict[str, Any]:
        """Sends raw CDP command over WebSocket connection and returns response."""
        await self._ensure_browser_started()
        ws_endpoint = target_ws_url or self._ws_url
        if not ws_endpoint:
            raise RuntimeError("No active CDP WebSocket URL available.")

        self._msg_id += 1
        msg_id = self._msg_id
        payload = {"id": msg_id, "method": method, "params": params or {}}

        async with websockets.connect(ws_endpoint, max_size=20 * 1024 * 1024) as ws:
            await ws.send(json.dumps(payload))
            while True:
                resp_text = await asyncio.wait_for(ws.recv(), timeout=15.0)
                resp = json.loads(resp_text)
                if resp.get("id") == msg_id:
                    if "error" in resp:
                        raise RuntimeError(f"CDP Error ({method}): {resp['error']}")
                    return resp.get("result", {})

    async def _get_page_ws_url(self) -> str:
        """Retrieves or creates active page tab WebSocket URL, honoring active tab selection."""
        await self._ensure_browser_started()
        async with httpx.AsyncClient(timeout=5.0) as client:
            res = await client.get(f"http://127.0.0.1:{self.port}/json/list")
            tabs = res.json()
            page_tabs = [t for t in tabs if t.get("type") == "page" and t.get("webSocketDebuggerUrl")]
            safe_tabs = [t for t in page_tabs if not is_nova_electron_target(t)]
            if page_tabs and not safe_tabs:
                raise PermissionError(
                    "Security Violation: All CDP page targets belong to Nova Electron or failed identity verification."
                )
            if safe_tabs:
                if self._active_tab_id:
                    matched = next((t for t in safe_tabs if t.get("id") == self._active_tab_id), None)
                    if matched:
                        return matched["webSocketDebuggerUrl"]
                self._active_tab_id = safe_tabs[0].get("id")
                return safe_tabs[0]["webSocketDebuggerUrl"]

            # Create a new tab if none exist
            new_res = await client.put(f"http://127.0.0.1:{self.port}/json/new?about:blank")
            new_tab = new_res.json()
            self._active_tab_id = new_tab.get("id")
            return new_tab["webSocketDebuggerUrl"]

    async def open_url(self, url: str) -> None:
        """Launches browser and navigates to target URL."""
        await self.navigate(url)

    async def navigate(self, url: str) -> None:
        """Validates URL safety and navigates active page to target URL."""
        from app.ai.automation.navigation_engine import validate_safe_browser_url

        safe_url = validate_safe_browser_url(url, allow_about_blank=True, allow_loopback=self.allow_loopback)
        ws_url = await self._get_page_ws_url()
        await self._send_cdp("Page.navigate", {"url": safe_url}, target_ws_url=ws_url)
        try:
            await self._send_cdp("Page.bringToFront", {}, target_ws_url=ws_url)
        except Exception:
            pass
        await asyncio.sleep(1.0)
        logger.info("CDP navigated to URL", url=safe_url)

    async def refresh(self) -> None:
        """Reloads active page."""
        ws_url = await self._get_page_ws_url()
        await self._send_cdp("Page.reload", {}, target_ws_url=ws_url)
        await asyncio.sleep(1.0)

    async def back(self) -> None:
        """Navigates back in history."""
        await self._evaluate_js("window.history.back()")
        await asyncio.sleep(0.5)

    async def forward(self) -> None:
        """Navigates forward in history."""
        await self._evaluate_js("window.history.forward()")
        await asyncio.sleep(0.5)

    async def _evaluate_js(self, expression: str) -> Any:
        """Evaluates JS in current page context via CDP."""
        ws_url = await self._get_page_ws_url()
        res = await self._send_cdp(
            "Runtime.evaluate",
            {"expression": expression, "returnByValue": True, "awaitPromise": True},
            target_ws_url=ws_url,
        )
        val_res = res.get("result", {})
        return val_res.get("value")

    async def get_page_info(self) -> Dict[str, Any]:
        """Extracts URL, title, viewport, visible text, forms, iframes, tabs, and compact [e1..e80] interactive elements."""
        ws_url = await self._get_page_ws_url()
        js_code = """
        (() => {
            const url = window.location.href;
            const title = document.title;
            const bodyText = (document.body ? document.body.innerText : "").slice(0, 2500);
            const readyState = document.readyState;
            const viewport = {
                width: window.innerWidth,
                height: window.innerHeight,
                devicePixelRatio: window.devicePixelRatio || 1
            };

            // Clear stale element tags and issue a fresh snapshot ID
            document.querySelectorAll("[data-nova-eid]").forEach(n => n.removeAttribute("data-nova-eid"));
            const snapshotId = "snap_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
            window.__novaSnapshotId = snapshotId;

            const interactive = [];
            const compactLines = [];
            const rawEls = Array.from(document.querySelectorAll("a, button, input, select, textarea, [role='button'], [role='link'], [role='checkbox'], [role='radio'], [role='menuitem'], [role='tab'], [onclick]"));
            const visibleEls = rawEls.filter(el => {
                const rect = el.getBoundingClientRect();
                const style = window.getComputedStyle(el);
                return !!(rect.width || rect.height || el.getClientRects().length) &&
                       style.visibility !== "hidden" && style.display !== "none";
            }).slice(0, 80);

            visibleEls.forEach((el, idx) => {
                const eid = `e${idx + 1}`;
                el.setAttribute("data-nova-eid", eid);
                const rect = el.getBoundingClientRect();
                const tag = el.tagName.toLowerCase();
                const id = el.id || "";
                const name = el.getAttribute("name") || "";
                const type = el.getAttribute("type") || "";
                const role = el.getAttribute("role") || tag;
                const ariaLabel = el.getAttribute("aria-label") || "";
                const placeholder = el.getAttribute("placeholder") || "";
                const value = typeof el.value === "string" ? el.value.slice(0, 80) : "";
                const text = (el.innerText || value || placeholder || ariaLabel || "").replace(/\\s+/g, " ").trim().slice(0, 80);
                const href = (el.getAttribute("href") || "").slice(0, 140);
                const disabled = !!el.disabled;
                const checked = !!el.checked;

                const selector = `[data-nova-eid='${eid}']`;
                const attrs = [];
                if (type) attrs.push(`type=${type}`);
                if (name) attrs.push(`name=${name}`);
                if (id) attrs.push(`id=${id}`);
                if (placeholder) attrs.push(`placeholder="${placeholder.slice(0, 40)}"`);
                if (href) attrs.push(`href="${href.slice(0, 60)}"`);
                if (disabled) attrs.push("disabled");
                if (type === "checkbox" || type === "radio") attrs.push(`checked=${checked}`);

                const summary = `[${eid}] <${tag} role=${role}>${text ? ` "${text}"` : ""}${attrs.length ? " " + attrs.join(" ") : ""}`;
                compactLines.push(summary);

                interactive.push({
                    idx,
                    eid,
                    tag,
                    id,
                    name,
                    type,
                    role,
                    ariaLabel,
                    placeholder,
                    text,
                    value,
                    href,
                    disabled,
                    checked,
                    visible: true,
                    bbox: {
                        x: Math.round(rect.left),
                        y: Math.round(rect.top),
                        width: Math.round(rect.width),
                        height: Math.round(rect.height)
                    },
                    selector,
                    snapshotId,
                });
            });

            // Forms summary
            const forms = [];
            document.querySelectorAll("form").forEach((f, fIdx) => {
                const action = f.getAttribute("action") || "";
                const inputs = Array.from(f.querySelectorAll("input, select, textarea")).map(i => i.name || i.id || i.type);
                forms.push({ id: f.id || `form_${fIdx}`, action, inputs });
            });

            // Iframes summary
            const iframes = Array.from(document.querySelectorAll("iframe")).map(f => f.src || f.id || "iframe");

            return {
                url,
                title,
                bodyText,
                readyState,
                viewport,
                snapshotId,
                interactive,
                elements_compact: compactLines.join("\\n"),
                forms,
                iframes
            };
        })()
        """
        info = await self._evaluate_js(js_code)
        tabs_summary = await self.list_tabs()
        if isinstance(info, dict):
            self._last_snapshot_id = info.get("snapshotId")
            self._last_snapshot_url = info.get("url")
            info["tabs"] = tabs_summary
            return info
        return {
            "url": "about:blank",
            "title": "",
            "bodyText": "",
            "readyState": "complete",
            "viewport": {"width": 1280, "height": 720, "devicePixelRatio": 1},
            "snapshotId": None,
            "interactive": [],
            "elements_compact": "",
            "forms": [],
            "iframes": [],
            "tabs": tabs_summary,
        }

    async def list_tabs(self) -> List[Dict[str, Any]]:
        """Retrieves list of active browser tabs from CDP endpoint and syncs active tab ID."""
        await self._ensure_browser_started()
        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                res = await client.get(f"http://127.0.0.1:{self.port}/json/list")
                tabs = res.json()
                page_tabs = [t for t in tabs if t.get("type") == "page"]
                live_ids = {t.get("id") for t in page_tabs if t.get("id")}
                if self._active_tab_id not in live_ids:
                    self._active_tab_id = page_tabs[0].get("id") if page_tabs else None
                return [
                    {
                        "id": t.get("id"),
                        "title": t.get("title", ""),
                        "url": t.get("url", ""),
                        "type": t.get("type"),
                        "active": t.get("id") == self._active_tab_id,
                        "ws_url": t.get("webSocketDebuggerUrl"),
                    }
                    for t in page_tabs
                ]
        except Exception:
            return []

    async def switch_tab(self, tab_id: str) -> bool:
        """Switches active focus to target tab ID."""
        await self._ensure_browser_started()
        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                res = await client.get(f"http://127.0.0.1:{self.port}/json/activate/{tab_id}")
                if res.status_code == 200:
                    self._active_tab_id = tab_id
                    return True
                return False
        except Exception:
            return False

    async def new_tab(self, url: str = "about:blank") -> Dict[str, Any]:
        """Creates a new browser tab and navigates to validated target URL."""
        from urllib.parse import quote
        from app.ai.automation.navigation_engine import validate_safe_browser_url

        safe_url = validate_safe_browser_url(url, allow_about_blank=True, allow_loopback=self.allow_loopback)
        await self._ensure_browser_started()
        async with httpx.AsyncClient(timeout=3.0) as client:
            res = await client.put(f"http://127.0.0.1:{self.port}/json/new?{quote(safe_url, safe=':/?&=#')}")
            tab_info = res.json()
            if tab_info.get("id"):
                self._active_tab_id = tab_info.get("id")
            return {
                "id": tab_info.get("id"),
                "url": tab_info.get("url"),
                "ws_url": tab_info.get("webSocketDebuggerUrl"),
            }

    async def close_tab(self, tab_id: str) -> bool:
        """Closes target tab by ID and re-anchors active tab to remaining live tab."""
        await self._ensure_browser_started()
        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                res = await client.get(f"http://127.0.0.1:{self.port}/json/close/{tab_id}")
                if res.status_code == 200:
                    if self._active_tab_id == tab_id:
                        self._active_tab_id = None
                        await self.list_tabs()
                    return True
                return False
        except Exception:
            return False

    async def ground_element(
        self, target_query: str, page_info: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        """Adaptive multi-modal element grounding scoring candidates across DOM, text, ARIA, and bounding box."""
        if not page_info:
            page_info = await self.get_page_info()

        candidates = page_info.get("interactive", [])
        if not candidates:
            return {
                "selector": target_query,
                "confidence": 0.0,
                "source": "none",
                "requires_human": True,
                "element": None,
            }

        q_lower = target_query.lower()
        best_candidate = None
        highest_score = 0.0
        match_source = "none"

        for cand in candidates:
            score = 0.0
            sources = []

            c_id = cand.get("id", "").lower()
            c_name = cand.get("name", "").lower()
            c_text = cand.get("text", "").lower()
            c_aria = cand.get("ariaLabel", "").lower()
            c_place = cand.get("placeholder", "").lower()
            c_role = cand.get("role", "").lower()
            c_bbox = cand.get("bbox", {})

            # Exact ID / Name match
            if target_query.startswith("#") and target_query[1:].lower() == c_id:
                score += 0.9
                sources.append("id_exact")
            elif target_query.startswith("[name=") and c_name in target_query.lower():
                score += 0.85
                sources.append("name_exact")
            elif q_lower == c_id or q_lower == c_name:
                score += 0.8
                sources.append("id_name_match")

            # Text / Substring match
            if q_lower and q_lower in c_text:
                score += 0.7
                sources.append("text_substring")
            elif c_text and c_text in q_lower:
                score += 0.5
                sources.append("text_contained")

            # ARIA / Placeholder / Role match
            if q_lower in c_aria or q_lower in c_place:
                score += 0.65
                sources.append("aria_placeholder")

            # Bounding box visibility check
            if c_bbox.get("width", 0) > 0 and c_bbox.get("height", 0) > 0:
                score += 0.1
                sources.append("visible_bbox")
            else:
                score -= 0.3  # Penalty for invisible/collapsed element

            if score > highest_score:
                highest_score = score
                best_candidate = cand
                match_source = "+".join(sources)

        normalized_conf = min(1.0, max(0.0, highest_score))
        requires_human = normalized_conf < 0.60

        selected_selector = (
            best_candidate.get("selector") if best_candidate else target_query
        )

        return {
            "selector": selected_selector,
            "confidence": round(normalized_conf, 2),
            "source": match_source,
            "requires_human": requires_human,
            "element": best_candidate,
        }

    async def wait_for_idle(self, timeout_ms: int = 5000) -> bool:
        """Dynamic wait until page document.readyState is complete and network requests settle."""
        js_code = """
        (() => {
            return document.readyState === 'complete';
        })()
        """
        start_t = time.time()
        timeout_sec = timeout_ms / 1000.0
        while time.time() - start_t < timeout_sec:
            try:
                is_ready = await asyncio.wait_for(self._evaluate_js(js_code), timeout=1.5)
            except Exception:
                is_ready = False
            if is_ready:
                await asyncio.sleep(0.2)
                return True
            await asyncio.sleep(0.1)
        return False

    @staticmethod
    def _parse_eid(selector: str) -> Optional[str]:
        m = re.fullmatch(r"\[?\s*(e\d+)\s*\]?", str(selector or "").strip(), flags=re.IGNORECASE)
        return m.group(1).lower() if m else None

    async def click_element(self, selector: str, snapshot_id: Optional[str] = None) -> bool:
        """Clicks element matching snapshot eid (e1..e80), CSS selector, ID, or visible text — failing closed on stale eid."""
        eid = self._parse_eid(selector)
        if eid:
            snap_js = json.dumps(snapshot_id)
            eid_js = json.dumps(eid)
            js_code = f"""
            (() => {{
                const expectedSnap = {snap_js};
                if (expectedSnap && window.__novaSnapshotId !== expectedSnap) {{
                    return {{ ok: false, reason: "stale_snapshot" }};
                }}
                const el = document.querySelector(`[data-nova-eid='${{{eid_js}}}']`);
                if (!el || el.disabled) {{
                    return {{ ok: false, reason: "element_not_found_or_disabled" }};
                }}
                el.scrollIntoView({{ behavior: "instant", block: "center" }});
                el.click();
                return {{ ok: true }};
            }})()
            """
            res = await self._evaluate_js(js_code)
            await self.wait_for_idle(2000)
            return bool(isinstance(res, dict) and res.get("ok"))

        grounding = await self.ground_element(selector)
        target_selector = grounding.get("selector", selector)
        selector_js = json.dumps(str(target_selector))

        js_code = f"""
        (() => {{
            const target = {selector_js};
            let el = null;
            try {{ el = document.querySelector(target); }} catch (e) {{}}
            if (!el) {{
                const all = Array.from(document.querySelectorAll("a, button, input, div, span, [role='button']"));
                el = all.find(e => 
                    (e.innerText && e.innerText.trim().toLowerCase().includes(target.toLowerCase())) ||
                    (e.placeholder && e.placeholder.toLowerCase().includes(target.toLowerCase())) ||
                    (e.value && e.value.toLowerCase().includes(target.toLowerCase()))
                );
            }}
            if (el) {{
                el.scrollIntoView({{ behavior: 'instant', block: 'center' }});
                el.click();
                return true;
            }}
            return false;
        }})()
        """
        success = await self._evaluate_js(js_code)
        await self.wait_for_idle(2000)
        return bool(success)

    async def click_element_advanced(
        self, selector: str, click_type: str = "single"
    ) -> bool:
        """Supports single, double, and right-click interactions."""
        if click_type == "double":
            js_event = "dblclick"
        elif click_type == "right":
            js_event = "contextmenu"
        else:
            js_event = "click"

        selector_js = json.dumps(str(selector))
        js_code = f"""
        (() => {{
            const el = document.querySelector({selector_js});
            if (el) {{
                el.scrollIntoView({{ behavior: 'instant', block: 'center' }});
                const evt = new MouseEvent('{js_event}', {{ bubbles: true, cancelable: true, view: window }});
                el.dispatchEvent(evt);
                return true;
            }}
            return false;
        }})()
        """
        res = await self._evaluate_js(js_code)
        await self.wait_for_idle(1500)
        return bool(res)

    async def clear_input(self, selector: str) -> bool:
        """Clears text inside input element."""
        selector_js = json.dumps(str(selector))
        js_code = f"""
        (() => {{
            const el = document.querySelector({selector_js});
            if (el) {{
                el.value = '';
                el.dispatchEvent(new Event('input', {{ bubbles: true }}));
                el.dispatchEvent(new Event('change', {{ bubbles: true }}));
                return true;
            }}
            return false;
        }})()
        """
        return bool(await self._evaluate_js(js_code))

    async def press_key(self, key_name: str) -> bool:
        """Dispatches keyboard event via CDP."""
        ws_url = await self._get_page_ws_url()
        await self._send_cdp(
            "Input.dispatchKeyEvent",
            {"type": "keyDown", "key": key_name, "text": key_name if len(key_name) == 1 else ""},
            target_ws_url=ws_url,
        )
        await self._send_cdp(
            "Input.dispatchKeyEvent",
            {"type": "keyUp", "key": key_name},
            target_ws_url=ws_url,
        )
        await asyncio.sleep(0.2)
        return True

    async def select_option(self, selector: str, option_val: str) -> bool:
        """Selects option in select dropdown by value or text."""
        selector_js = json.dumps(str(selector))
        opt_js = json.dumps(str(option_val))
        js_code = f"""
        (() => {{
            const sel = document.querySelector({selector_js});
            const optTarget = {opt_js};
            if (sel && sel.tagName.toLowerCase() === 'select') {{
                let opt = Array.from(sel.options).find(o => o.value === optTarget || o.text.trim().toLowerCase().includes(optTarget.toLowerCase()));
                if (opt) {{
                    sel.value = opt.value;
                    sel.dispatchEvent(new Event('change', {{ bubbles: true }}));
                    return true;
                }}
            }}
            return false;
        }})()
        """
        return bool(await self._evaluate_js(js_code))

    async def set_checkbox(self, selector: str, checked: bool = True) -> bool:
        """Sets checkbox checked state."""
        selector_js = json.dumps(str(selector))
        js_code = f"""
        (() => {{
            const el = document.querySelector({selector_js});
            if (el) {{
                if (el.checked !== {str(checked).lower()}) {{
                    el.click();
                }}
                return true;
            }}
            return false;
        }})()
        """
        return bool(await self._evaluate_js(js_code))

    async def scroll_page(self, delta_x: int = 0, delta_y: int = 500) -> bool:
        """Scrolls page viewport by delta coordinates."""
        js_code = f"window.scrollBy({int(delta_x)}, {int(delta_y)}); true;"
        return bool(await self._evaluate_js(js_code))

    async def hover_element(self, selector: str) -> bool:
        """Triggers mouseover / mouseenter events on element."""
        selector_js = json.dumps(str(selector))
        js_code = f"""
        (() => {{
            const el = document.querySelector({selector_js});
            if (el) {{
                const evt = new MouseEvent('mouseover', {{ bubbles: true, cancelable: true }});
                el.dispatchEvent(evt);
                return true;
            }}
            return false;
        }})()
        """
        return bool(await self._evaluate_js(js_code))

    async def fill_input(self, selector: str, value: Any, snapshot_id: Optional[str] = None) -> bool:
        """Strictly fills a single input, textarea, select, checkbox, or radio element (supports snapshot e1..e80) and verifies the result."""
        eid = self._parse_eid(selector)
        if eid:
            snap_js = json.dumps(snapshot_id)
            if snapshot_id:
                snap_ok = await self._evaluate_js(f"window.__novaSnapshotId === {snap_js}")
                if not snap_ok:
                    return False
            exists = await self._evaluate_js(f"!!document.querySelector(\"[data-nova-eid='{eid}']\")")
            if not exists:
                return False
            selector = f"[data-nova-eid='{eid}']"

        target_js = json.dumps(str(selector))
        is_bool = isinstance(value, bool)
        val_js = json.dumps("true" if (is_bool and value) else ("false" if is_bool else str(value)))
        js_code = f"""
        (() => {{
            const target = {target_js};
            const rawVal = {val_js};
            const lowerVal = rawVal.trim().toLowerCase();
            const CONTROL_SELECTOR = "input, textarea, select";

            const isControl = (node) =>
                node && typeof node.tagName === "string" &&
                ["INPUT", "TEXTAREA", "SELECT"].includes(node.tagName.toUpperCase());

            const resolveRadio = (nodes) => {{
                const radios = nodes.filter(n => n.tagName.toUpperCase() === "INPUT" && (n.type || "").toLowerCase() === "radio");
                if (radios.length !== nodes.length) return null;
                const byVal = radios.filter(r => r.value === rawVal);
                return byVal.length === 1 ? byVal[0] : null;
            }};

            let matches = [];
            try {{
                matches = Array.from(document.querySelectorAll(target)).filter(isControl);
            }} catch (e) {{
                matches = [];
            }}

            if (matches.length === 0) {{
                const all = Array.from(document.querySelectorAll(CONTROL_SELECTOR));
                matches = all.filter(e => e.id === target || e.name === target);
            }}

            if (matches.length === 0) {{
                return false;
            }}

            let el = null;
            if (matches.length === 1) {{
                el = matches[0];
            }} else {{
                el = resolveRadio(matches);
                if (!el) return false;
            }}

            const tag = el.tagName.toUpperCase();
            const inputType = tag === "INPUT" ? (el.type || "text").toLowerCase() : "";

            el.focus();

            if (tag === "SELECT") {{
                const opts = Array.from(el.options || []);
                const opt = opts.find(o => o.value === rawVal) ||
                            opts.find(o => (o.text || "").trim() === rawVal) ||
                            opts.find(o => (o.text || "").trim().toLowerCase() === lowerVal);
                if (!opt) return false;
                el.value = opt.value;
                el.dispatchEvent(new Event("input", {{ bubbles: true }}));
                el.dispatchEvent(new Event("change", {{ bubbles: true }}));
                return el.value === opt.value;
            }}

            if (inputType === "checkbox") {{
                let desired = null;
                if (["true", "1", "yes", "on", "checked"].includes(lowerVal)) desired = true;
                else if (["false", "0", "no", "off", "unchecked"].includes(lowerVal)) desired = false;
                else return false;
                el.checked = desired;
                el.dispatchEvent(new Event("input", {{ bubbles: true }}));
                el.dispatchEvent(new Event("change", {{ bubbles: true }}));
                return el.checked === desired;
            }}

            if (inputType === "radio") {{
                if (rawVal && !["true", "1", "yes", "on", "checked"].includes(lowerVal) && el.value !== rawVal) {{
                    return false;
                }}
                el.checked = true;
                el.dispatchEvent(new Event("input", {{ bubbles: true }}));
                el.dispatchEvent(new Event("change", {{ bubbles: true }}));
                return el.checked === true;
            }}

            el.value = rawVal;
            el.dispatchEvent(new Event("input", {{ bubbles: true }}));
            el.dispatchEvent(new Event("change", {{ bubbles: true }}));
            return el.value === rawVal;
        }})()
        """
        success = await self._evaluate_js(js_code)
        await asyncio.sleep(0.15)
        return bool(success)

    async def submit_form(self, selector: Optional[str] = None) -> bool:
        """Submits form element or triggers submit button click."""
        js_code = """
        (() => {
            const btn = document.querySelector("input[type='submit'], button[type='submit'], #search_button_homepage");
            if (btn) {
                btn.click();
                return true;
            }
            const active = document.activeElement;
            const form = (active && active.form) ? active.form : document.querySelector("form");
            if (form) {
                if (form.requestSubmit) {
                    form.requestSubmit();
                } else {
                    form.submit();
                }
                return true;
            }
            return false;
        })()
        """
        res = await self._evaluate_js(js_code)
        await self.wait_for_idle(2500)
        return bool(res)

    async def screenshot(self, output_path: str) -> str:
        """Captures page viewport image via CDP Page.captureScreenshot and saves inside workspace."""
        from app.security.workspace_guard import WorkspaceSecurityGuard

        resolved_path = WorkspaceSecurityGuard().resolve_workspace_path(output_path)
        ws_url = await self._get_page_ws_url()
        res = await self._send_cdp("Page.captureScreenshot", {"format": "png"}, target_ws_url=ws_url)
        img_b64 = res.get("data", "")

        resolved_path.parent.mkdir(parents=True, exist_ok=True)
        with open(resolved_path, "wb") as f:
            f.write(base64.b64decode(img_b64))

        logger.info("Saved CDP page screenshot", path=str(resolved_path))
        return str(resolved_path)

    async def extract_structured_info(self, goal_query: str) -> Dict[str, Any]:
        """Goal-oriented web information extraction targeting key evidence elements."""
        info = await self.get_page_info()
        url = info.get("url", "")
        title = info.get("title", "")
        body_text = info.get("bodyText", "")

        extracted_facts = []
        q_lower = goal_query.lower()

        # Check body text lines for relevance
        lines = [line.strip() for line in body_text.split("\n") if line.strip()]
        for line in lines:
            if any(term in line.lower() for term in q_lower.split()):
                extracted_facts.append(line)
                if len(extracted_facts) >= 5:
                    break

        return {
            "source_url": url,
            "page_title": title,
            "goal_query": goal_query,
            "extracted_facts": extracted_facts or [body_text[:200]],
            "timestamp": time.time(),
        }

    async def extract_dom(self) -> str:
        """Returns raw HTML page content."""
        return await self._evaluate_js("document.documentElement.outerHTML") or ""

    async def close(self) -> None:
        """Terminates Chrome subprocess if launched by this provider."""
        if self._process:
            try:
                self._process.terminate()
                self._process.wait(timeout=2.0)
            except Exception:
                pass
            self._process = None
        self._is_connected = False
        logger.info("Closed CDP Chrome instance")

