"""Window Manager controlling OS application window focus, geometry, and enumeration via Win32ApiWrapper."""

import sys
from typing import Any, List, Optional
import structlog

from app.ai.automation.exceptions import WindowNotFoundError
from app.ai.automation.models import WindowAction, WindowInfo
from app.ai.desktop_automation.win32_api_wrapper import Win32ApiWrapper

logger = structlog.get_logger("window_manager")


class WindowManager:
    """Manages open desktop application windows, focus, state transitions, and closing via Win32 ctypes."""

    def __init__(self) -> None:
        self._windows: List[WindowInfo] = []
        self._win32 = Win32ApiWrapper()

    async def list_windows(self) -> List[WindowInfo]:
        """Enumerate real active visible desktop windows on Windows."""
        if sys.platform != "win32":
            return []
        fg = self._win32.get_foreground_window_info()
        fg_hwnd = fg.get("hwnd_int") if fg else None
        raw_windows = self._win32.list_visible_windows()
        self._windows = [
            WindowInfo(
                handle=int(w.get("hwndInt") or 0),
                title=str(w.get("title") or ""),
                process_name=str(w.get("processName") or ""),
                pid=int(w.get("pid") or 0),
                is_active=(w.get("hwndInt") == fg_hwnd),
            )
            for w in raw_windows
        ]
        return list(self._windows)

    async def focus_window(self, title_or_handle: Any) -> WindowInfo:
        """Bring exact/prefix matched visible window to foreground."""
        query = hex(title_or_handle) if isinstance(title_or_handle, int) else str(title_or_handle)
        res = self._win32.focus_window_by_name(query)
        if res.get("status") != "COMPLETED":
            raise WindowNotFoundError(res.get("message") or f"Window matching '{title_or_handle}' not found.")
        data = res.get("resultData") or {}
        win = WindowInfo(
            handle=int(data.get("hwndInt") or 0),
            title=str(data.get("title") or query),
            process_name=str(data.get("processName") or ""),
            pid=int(data.get("pid") or 0),
            is_active=True,
        )
        logger.info("Focused window", handle=win.handle, title=win.title)
        return win

    async def perform_action(self, title_or_handle: Any, action: WindowAction, **kwargs: Any) -> WindowInfo:
        """Perform real Win32 state action on target window (focus, minimize, maximize, restore, close)."""
        query = hex(title_or_handle) if isinstance(title_or_handle, int) else str(title_or_handle)
        if action == WindowAction.FOCUS:
            return await self.focus_window(title_or_handle)

        state_map = {
            WindowAction.MINIMIZE: "MINIMIZE",
            WindowAction.MAXIMIZE: "MAXIMIZE",
            WindowAction.RESTORE: "RESTORE",
            WindowAction.CLOSE: "CLOSE",
        }
        if action in state_map:
            res = self._win32.set_window_state_by_name(query, state_map[action])
            if res.get("status") == "DENIED":
                raise PermissionError(res.get("message") or "Protected window cannot be modified.")
            if res.get("status") != "COMPLETED":
                raise WindowNotFoundError(res.get("message") or f"Window matching '{title_or_handle}' not found.")
            data = res.get("resultData") or {}
            win = WindowInfo(
                handle=int(data.get("hwndInt") or 0),
                title=str(data.get("title") or query),
                process_name=str(data.get("processName") or ""),
                pid=int(data.get("pid") or 0),
                is_active=(action != WindowAction.MINIMIZE and action != WindowAction.CLOSE),
                is_minimized=(action == WindowAction.MINIMIZE),
            )
            logger.info("Executed window action", action=action.value, handle=win.handle)
            return win

        win = await self.focus_window(title_or_handle)
        logger.info("Executed window action", action=action.value, handle=win.handle)
        return win
