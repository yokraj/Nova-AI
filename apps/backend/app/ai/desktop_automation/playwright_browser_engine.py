"""Playwright Browser Engine integrating Chromium, Edge, and Firefox for web automation.
"""

from typing import Any, Dict, Optional
from app.ai.desktop_automation.models import BrowserTab, PlaywrightBrowserOptions


class PlaywrightBrowserEngine:
    """Quarantined placeholder — Playwright is not installed; fails closed instead of faking execution."""

    def __init__(self, options: Optional[PlaywrightBrowserOptions] = None) -> None:
        self.options = options or PlaywrightBrowserOptions()
        self._active_context = False

    async def launch_browser_session(self, browser_type: str = "chromium", headless: bool = False) -> Dict[str, Any]:
        raise NotImplementedError(
            "MOCK_EXECUTOR_DISABLED: PlaywrightBrowserEngine is not implemented; use ChromeCDPBrowserProvider."
        )

    async def navigate_page(self, url: str) -> BrowserTab:
        raise NotImplementedError(
            "MOCK_EXECUTOR_DISABLED: PlaywrightBrowserEngine is not implemented; use ChromeCDPBrowserProvider."
        )

    async def handle_popup_dialogs(self) -> Dict[str, Any]:
        raise NotImplementedError(
            "MOCK_EXECUTOR_DISABLED: PlaywrightBrowserEngine is not implemented; use ChromeCDPBrowserProvider."
        )

    async def inspect_network_traffic(self) -> Dict[str, Any]:
        raise NotImplementedError(
            "MOCK_EXECUTOR_DISABLED: PlaywrightBrowserEngine is not implemented; use ChromeCDPBrowserProvider."
        )
