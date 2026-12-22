"""Tab Manager managing browser tabs (new, close, switch, list, and CDP sync)."""

from typing import Any, Dict, List, Optional
import structlog

logger = structlog.get_logger("tab_manager")


class TabManager:
    """Manages multi-tab browser context state synchronized with live CDP targets."""

    def __init__(self) -> None:
        self._tabs: List[Dict[str, str]] = [
            {"tab_id": "tab_1", "title": "New Tab", "url": "about:blank"},
        ]
        self._active_tab_id: Optional[str] = "tab_1"

    def sync_from_cdp(
        self,
        live_tabs: List[Dict[str, Any]],
        active_tab_id: Optional[str] = None,
    ) -> List[Dict[str, str]]:
        """Reconciles tab cache with live CDP targets, eliminating stale or duplicate entries."""
        seen: set[str] = set()
        synced: List[Dict[str, str]] = []
        for entry in live_tabs or []:
            tid = str(entry.get("id") or entry.get("tab_id") or "").strip()
            if not tid or tid in seen:
                continue
            seen.add(tid)
            synced.append(
                {
                    "tab_id": tid,
                    "title": str(entry.get("title") or ""),
                    "url": str(entry.get("url") or "about:blank"),
                }
            )
        self._tabs = synced
        if active_tab_id and active_tab_id in seen:
            self._active_tab_id = active_tab_id
        elif self._active_tab_id not in seen:
            self._active_tab_id = synced[0]["tab_id"] if synced else None
        return list(self._tabs)

    async def create_tab(self, url: str = "about:blank") -> Dict[str, str]:
        """Open new tab."""
        tab_id = f"tab_{len(self._tabs) + 1}"
        tab = {"tab_id": tab_id, "title": "Page", "url": url}
        self._tabs.append(tab)
        self._active_tab_id = tab_id
        logger.info("Created browser tab", tab_id=tab_id, url=url)
        return tab

    async def close_tab(self, tab_id: str) -> bool:
        """Close specified browser tab."""
        self._tabs = [t for t in self._tabs if t["tab_id"] != tab_id]
        if self._tabs:
            if self._active_tab_id == tab_id or not any(t["tab_id"] == self._active_tab_id for t in self._tabs):
                self._active_tab_id = self._tabs[-1]["tab_id"]
        else:
            self._active_tab_id = None
        logger.info("Closed browser tab", tab_id=tab_id)
        return True

    async def switch_tab(self, tab_id: str) -> Dict[str, str]:
        """Switch active tab."""
        for t in self._tabs:
            if t["tab_id"] == tab_id:
                self._active_tab_id = tab_id
                logger.info("Switched active browser tab", tab_id=tab_id)
                return t
        raise ValueError(f"Tab '{tab_id}' not found.")

    async def list_tabs(self) -> List[Dict[str, str]]:
        """List active tabs."""
        return list(self._tabs)
