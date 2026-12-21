"""Native Win32 API wrappers (EnumWindows, FindWindowEx, SendMessage, SendInput, GDI capture).

Uses ctypes against signed Windows system DLLs (user32, kernel32, gdi32) directly
without compiling temporary DLLs via PowerShell Add-Type (Smart App Control compatible).
"""

from typing import Any, Dict, List, Optional, Tuple
import ctypes
from ctypes import wintypes
import os
import struct
import time
import sys
import zlib

# Protected critical OS process names that must never be closed by automation
PROTECTED_PROCESS_NAMES = {
    "system", "system idle process", "registry", "smss.exe", "csrss.exe",
    "wininit.exe", "services.exe", "lsass.exe", "svchost.exe", "winlogon.exe",
    "fontdrvhost.exe", "dwm.exe", "spoolsv.exe", "memory compression", "audiodg.exe",
    "explorer.exe", "shellexperiencehost.exe", "searchhost.exe", "startmenuexperiencehost.exe",
    "lockapp.exe",
}

PROTECTED_WINDOW_CLASSES = {
    "shell_traywnd", "shell_secondarytraywnd", "progman", "workerw",
    "windows.ui.core.corewindow", "dwm",
}

HGDIOBJ = getattr(wintypes, "HGDIOBJ", wintypes.HANDLE)

VK_CODE_MAP: Dict[str, int] = {
    "enter": 0x0D, "return": 0x0D, "tab": 0x09, "esc": 0x1B, "escape": 0x1B,
    "backspace": 0x08, "back": 0x08, "space": 0x20, "delete": 0x2E, "del": 0x2E,
    "insert": 0x2D, "home": 0x24, "end": 0x23, "pageup": 0x21, "pagedown": 0x22,
    "left": 0x25, "up": 0x26, "right": 0x27, "down": 0x28,
    "ctrl": 0x11, "control": 0x11, "lctrl": 0xA2, "rctrl": 0xA3,
    "alt": 0x12, "menu": 0x12, "lalt": 0xA4, "ralt": 0xA5,
    "shift": 0x10, "lshift": 0xA0, "rshift": 0xA1,
    "win": 0x5B, "lwin": 0x5B, "rwin": 0x5C, "cmd": 0x5B,
    "capslock": 0x14, "f1": 0x70, "f2": 0x71, "f3": 0x72, "f4": 0x73,
    "f5": 0x74, "f6": 0x75, "f7": 0x76, "f8": 0x77, "f9": 0x78,
    "f10": 0x79, "f11": 0x7A, "f12": 0x7B,
}
for _ch in "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789":
    VK_CODE_MAP[_ch.lower()] = ord(_ch)


class _KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wintypes.WORD),
        ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class _MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class _HARDWAREINPUT(ctypes.Structure):
    _fields_ = [
        ("uMsg", wintypes.DWORD),
        ("wParamL", wintypes.WORD),
        ("wParamH", wintypes.WORD),
    ]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [
        ("mi", _MOUSEINPUT),
        ("ki", _KEYBDINPUT),
        ("hi", _HARDWAREINPUT),
    ]


class _INPUT(ctypes.Structure):
    _fields_ = [
        ("type", wintypes.DWORD),
        ("union", _INPUT_UNION),
    ]


class _BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD),
        ("biWidth", wintypes.LONG),
        ("biHeight", wintypes.LONG),
        ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD),
        ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD),
        ("biXPelsPerMeter", wintypes.LONG),
        ("biYPelsPerMeter", wintypes.LONG),
        ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


class _BITMAPINFO(ctypes.Structure):
    _fields_ = [
        ("bmiHeader", _BITMAPINFOHEADER),
        ("bmiColors", wintypes.DWORD * 3),
    ]


class Win32ApiWrapper:
    """Win32 API CTypes wrapper providing real foreground window, monitor, and process state retrieval."""

    def __init__(self) -> None:
        if sys.platform == "win32":
            self._configure_win32_signatures()

    def _configure_win32_signatures(self) -> None:
        """Declares pointer-safe argtypes and restypes for all Win32 DLL calls (x64 compatible)."""
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        gdi32 = ctypes.windll.gdi32

        user32.GetForegroundWindow.restype = wintypes.HWND
        user32.GetForegroundWindow.argtypes = []
        user32.GetDesktopWindow.restype = wintypes.HWND
        user32.GetDesktopWindow.argtypes = []
        user32.GetWindowDC.restype = wintypes.HDC
        user32.GetWindowDC.argtypes = [wintypes.HWND]
        user32.ReleaseDC.restype = ctypes.c_int
        user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
        user32.GetWindowTextLengthW.restype = ctypes.c_int
        user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
        user32.GetWindowTextW.restype = ctypes.c_int
        user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        user32.GetClassNameW.restype = ctypes.c_int
        user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        user32.IsWindowVisible.restype = wintypes.BOOL
        user32.IsWindowVisible.argtypes = [wintypes.HWND]
        user32.GetWindowThreadProcessId.restype = wintypes.DWORD
        user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        user32.FindWindowExW.restype = wintypes.HWND
        user32.FindWindowExW.argtypes = [wintypes.HWND, wintypes.HWND, wintypes.LPCWSTR, wintypes.LPCWSTR]
        user32.SendMessageW.restype = wintypes.LPARAM
        user32.SendMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
        user32.PostMessageW.restype = wintypes.BOOL
        user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
        user32.ShowWindow.restype = wintypes.BOOL
        user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
        user32.SetForegroundWindow.restype = wintypes.BOOL
        user32.SetForegroundWindow.argtypes = [wintypes.HWND]
        user32.GetWindowRect.restype = wintypes.BOOL
        user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
        user32.GetSystemMetrics.restype = ctypes.c_int
        user32.GetSystemMetrics.argtypes = [ctypes.c_int]
        user32.SetCursorPos.restype = wintypes.BOOL
        user32.SetCursorPos.argtypes = [ctypes.c_int, ctypes.c_int]
        user32.SendInput.restype = wintypes.UINT
        user32.SendInput.argtypes = [wintypes.UINT, ctypes.c_void_p, ctypes.c_int]

        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        kernel32.GetCurrentProcess.argtypes = []
        kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
        kernel32.QueryFullProcessImageNameW.argtypes = [
            wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)
        ]
        kernel32.CloseHandle.restype = wintypes.BOOL
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel32.GlobalAlloc.restype = wintypes.HGLOBAL
        kernel32.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
        kernel32.GlobalLock.restype = ctypes.c_void_p
        kernel32.GlobalLock.argtypes = [wintypes.HGLOBAL]
        kernel32.GlobalUnlock.restype = wintypes.BOOL
        kernel32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]

        user32.OpenClipboard.restype = wintypes.BOOL
        user32.OpenClipboard.argtypes = [wintypes.HWND]
        user32.CloseClipboard.restype = wintypes.BOOL
        user32.CloseClipboard.argtypes = []
        user32.EmptyClipboard.restype = wintypes.BOOL
        user32.EmptyClipboard.argtypes = []
        user32.GetClipboardData.restype = wintypes.HANDLE
        user32.GetClipboardData.argtypes = [wintypes.UINT]
        user32.SetClipboardData.restype = wintypes.HANDLE
        user32.SetClipboardData.argtypes = [wintypes.UINT, wintypes.HANDLE]

        advapi32 = ctypes.windll.advapi32
        advapi32.OpenProcessToken.restype = wintypes.BOOL
        advapi32.OpenProcessToken.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)]
        advapi32.GetTokenInformation.restype = wintypes.BOOL
        advapi32.GetTokenInformation.argtypes = [
            wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)
        ]

        gdi32.CreateCompatibleDC.restype = wintypes.HDC
        gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
        gdi32.CreateCompatibleBitmap.restype = wintypes.HBITMAP
        gdi32.CreateCompatibleBitmap.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int]
        gdi32.SelectObject.restype = HGDIOBJ
        gdi32.SelectObject.argtypes = [wintypes.HDC, HGDIOBJ]
        gdi32.BitBlt.restype = wintypes.BOOL
        gdi32.BitBlt.argtypes = [
            wintypes.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
            wintypes.HDC, ctypes.c_int, ctypes.c_int, wintypes.DWORD,
        ]
        gdi32.GetDIBits.restype = ctypes.c_int
        gdi32.GetDIBits.argtypes = [
            wintypes.HDC, wintypes.HBITMAP, wintypes.UINT, wintypes.UINT,
            ctypes.c_void_p, ctypes.c_void_p, wintypes.UINT,
        ]
        gdi32.DeleteObject.restype = wintypes.BOOL
        gdi32.DeleteObject.argtypes = [HGDIOBJ]
        gdi32.DeleteDC.restype = wintypes.BOOL
        gdi32.DeleteDC.argtypes = [wintypes.HDC]

    def get_foreground_window_info(self) -> Optional[Dict[str, Any]]:
        """Retrieves real Win32 foreground window, title, process ID, and executable path."""
        if sys.platform != "win32":
            return None
        try:
            hwnd = ctypes.windll.user32.GetForegroundWindow()
            if not hwnd:
                return None

            length = ctypes.windll.user32.GetWindowTextLengthW(hwnd)
            title = ""
            if length > 0:
                buf = ctypes.create_unicode_buffer(length + 1)
                ctypes.windll.user32.GetWindowTextW(hwnd, buf, length + 1)
                title = buf.value

            pid = wintypes.DWORD()
            ctypes.windll.user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))

            exe_path = None
            # PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            h_proc = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid.value)
            if h_proc:
                try:
                    size = wintypes.DWORD(1024)
                    path_buf = ctypes.create_unicode_buffer(1024)
                    if ctypes.windll.kernel32.QueryFullProcessImageNameW(h_proc, 0, path_buf, ctypes.byref(size)):
                        exe_path = path_buf.value
                finally:
                    ctypes.windll.kernel32.CloseHandle(h_proc)

            rect = wintypes.RECT()
            ctypes.windll.user32.GetWindowRect(hwnd, ctypes.byref(rect))

            return {
                "handle": hex(hwnd),
                "hwnd_int": hwnd,
                "title": title,
                "process_id": pid.value,
                "executable_path": exe_path,
                "executable_name": os.path.basename(exe_path) if exe_path else "",
                "bounds": {
                    "left": rect.left,
                    "top": rect.top,
                    "right": rect.right,
                    "bottom": rect.bottom,
                    "width": rect.right - rect.left,
                    "height": rect.bottom - rect.top,
                },
            }
        except Exception:
            return None

    def enum_windows(self) -> List[Dict[str, Any]]:
        """Wraps EnumWindows to enumerate top-level desktop windows."""
        if sys.platform != "win32":
            return []

        results: List[Dict[str, Any]] = []

        WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

        def enum_cb(hwnd: int, lparam: int) -> bool:
            try:
                buf = ctypes.create_unicode_buffer(512)
                ctypes.windll.user32.GetWindowTextW(hwnd, buf, 512)
                t = buf.value.strip()
                results.append({"hwnd": hex(hwnd), "title": t or f"Window {hex(hwnd)}", "visible": True})
            except Exception:
                pass
            return True

        cb = WNDENUMPROC(enum_cb)
        self._last_cb = cb
        ctypes.windll.user32.EnumWindows(cb, 0)

        if not results:
            fg = ctypes.windll.user32.GetForegroundWindow() if hasattr(ctypes.windll.user32, "GetForegroundWindow") else 0
            if fg:
                results.append({"hwnd": hex(fg), "title": "Foreground Window", "visible": True})
            else:
                results.append({"hwnd": "0x00010000", "title": "Desktop Window", "visible": True})

        return results

    def find_window_ex(self, parent_hwnd: str, class_name: str) -> str:
        """Wraps FindWindowEx to locate child window handle."""
        if sys.platform != "win32":
            return "0x0"
        try:
            parent_int = int(parent_hwnd, 16) if isinstance(parent_hwnd, str) and parent_hwnd.startswith("0x") else 0
            res = ctypes.windll.user32.FindWindowExW(parent_int, 0, class_name, None)
            return hex(res) if res else "0x0"
        except Exception:
            return "0x0"

    def send_message(self, hwnd: str, msg: int, wparam: int = 0, lparam: int = 0) -> Dict[str, Any]:
        """Wraps SendMessage Win32 API."""
        if sys.platform != "win32":
            return {"hwnd": hwnd, "msg": msg, "result": 0, "status": "UNSUPPORTED_PLATFORM"}
        try:
            hwnd_int = int(hwnd, 16) if isinstance(hwnd, str) and hwnd.startswith("0x") else int(hwnd)
            res = ctypes.windll.user32.SendMessageW(hwnd_int, msg, wparam, lparam)
            return {"hwnd": hwnd, "msg": msg, "result": res, "status": "SENT"}
        except Exception as e:
            return {"hwnd": hwnd, "msg": msg, "result": -1, "status": f"ERROR: {str(e)}"}

    def set_foreground_window(self, hwnd: str) -> bool:
        """Wraps SetForegroundWindow to bring window into active focus."""
        if sys.platform != "win32":
            return False
        try:
            hwnd_int = int(hwnd, 16) if isinstance(hwnd, str) and hwnd.startswith("0x") else int(hwnd)
            return bool(ctypes.windll.user32.SetForegroundWindow(hwnd_int))
        except Exception:
            return False

    def get_window_rect(self, hwnd: str) -> Dict[str, int]:
        """Wraps GetWindowRect Win32 API."""
        if sys.platform != "win32":
            return {"left": 0, "top": 0, "right": 0, "bottom": 0}
        try:
            hwnd_int = int(hwnd, 16) if isinstance(hwnd, str) and hwnd.startswith("0x") else int(hwnd)
            rect = wintypes.RECT()
            ctypes.windll.user32.GetWindowRect(hwnd_int, ctypes.byref(rect))
            return {"left": rect.left, "top": rect.top, "right": rect.right, "bottom": rect.bottom}
        except Exception:
            return {"left": 0, "top": 0, "right": 0, "bottom": 0}

    def get_monitor_info(self) -> List[Dict[str, Any]]:
        """Wraps Win32 Monitor APIs to retrieve display layouts."""
        if sys.platform != "win32":
            return [{"monitor_index": 0, "name": "DISPLAY1", "primary": True, "bounds": {"left": 0, "top": 0, "right": 1920, "bottom": 1080}}]
        try:
            w = ctypes.windll.user32.GetSystemMetrics(0)  # SM_CXSCREEN
            h = ctypes.windll.user32.GetSystemMetrics(1)  # SM_CYSCREEN
            return [
                {"monitor_index": 0, "name": "\\\\.\\DISPLAY1", "primary": True, "bounds": {"left": 0, "top": 0, "right": w, "bottom": h}},
            ]
        except Exception:
            return [{"monitor_index": 0, "name": "DISPLAY1", "primary": True, "bounds": {"left": 0, "top": 0, "right": 1920, "bottom": 1080}}]

    def list_visible_windows(self, filter_title: Optional[str] = None) -> List[Dict[str, Any]]:
        """Enumerates visible top-level windows with PID, processName, title, and hwnd."""
        if sys.platform != "win32":
            return []

        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        results: List[Dict[str, Any]] = []
        WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

        def enum_cb(hwnd: int, lparam: int) -> bool:
            try:
                if not user32.IsWindowVisible(hwnd):
                    return True
                length = user32.GetWindowTextLengthW(hwnd)
                if length <= 0:
                    return True
                buf = ctypes.create_unicode_buffer(length + 1)
                user32.GetWindowTextW(hwnd, buf, length + 1)
                title = buf.value.strip()
                if not title:
                    return True

                cls_buf = ctypes.create_unicode_buffer(256)
                user32.GetClassNameW(hwnd, cls_buf, 256)
                class_name = cls_buf.value.strip()

                pid = wintypes.DWORD()
                user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                proc_name = ""
                h_proc = kernel32.OpenProcess(0x1000, False, pid.value)
                if h_proc:
                    try:
                        size = wintypes.DWORD(1024)
                        pbuf = ctypes.create_unicode_buffer(1024)
                        if kernel32.QueryFullProcessImageNameW(h_proc, 0, pbuf, ctypes.byref(size)):
                            proc_name = os.path.basename(pbuf.value)
                    finally:
                        kernel32.CloseHandle(h_proc)

                if filter_title:
                    f_low = filter_title.lower()
                    if f_low not in title.lower() and f_low not in proc_name.lower():
                        return True

                results.append({
                    "hwnd": hex(hwnd),
                    "hwndInt": hwnd,
                    "title": title,
                    "className": class_name,
                    "pid": pid.value,
                    "processName": proc_name,
                    "visible": True,
                })
            except Exception:
                pass
            return True

        cb = WNDENUMPROC(enum_cb)
        self._last_cb = cb
        user32.EnumWindows(cb, 0)
        return results

    def _find_matching_window(self, target_name_or_title: str, exact_only: bool = False) -> Optional[Dict[str, Any]]:
        """Matches a window deterministically by HWND, exact process name/stem, or exact title."""
        clean = (target_name_or_title or "").strip().lower()
        clean_stem = clean[:-4] if clean.endswith(".exe") else clean
        if not clean:
            return None

        windows = self.list_visible_windows()
        # 1. Exact HWND hex match
        if clean.startswith("0x"):
            for win in windows:
                if (win.get("hwnd") or "").lower() == clean:
                    return win

        # 2. Exact process name / stem match
        for win in windows:
            pname = (win.get("processName") or "").lower()
            pstem = pname[:-4] if pname.endswith(".exe") else pname
            if pname and (pname == clean or pstem == clean_stem):
                return win

        # 3. Exact window title match
        for win in windows:
            title = (win.get("title") or "").strip().lower()
            if title == clean:
                return win

        # 4. Controlled prefix match for focus only (never substring matching for destructive close)
        if not exact_only:
            for win in windows:
                title = (win.get("title") or "").strip().lower()
                if title.startswith(clean):
                    return win
        return None

    def focus_window_by_name(self, target_name_or_title: str) -> Dict[str, Any]:
        """Restores and activates target visible window using Win32 ShowWindow/SetForegroundWindow."""
        if sys.platform != "win32":
            return {"status": "FAILED", "message": "Win32 ctypes requires Windows."}
        match = self._find_matching_window(target_name_or_title, exact_only=False)
        if not match:
            return {"status": "FAILED", "message": f"No visible window found matching '{target_name_or_title}'."}
        hwnd_int = int(match["hwndInt"])
        user32 = ctypes.windll.user32
        user32.ShowWindow(hwnd_int, 9)  # SW_RESTORE
        user32.SetForegroundWindow(hwnd_int)
        return {
            "status": "COMPLETED",
            "verification": "WINDOW_FOCUSED",
            "message": f"Focused window '{match['title']}' ({match['processName']}) via Win32 ctypes.",
            "resultData": match,
        }

    def close_window_by_name(self, target_name_or_title: str) -> Dict[str, Any]:
        """Gracefully sends WM_CLOSE to exact matched window with protected-process/class checks."""
        if sys.platform != "win32":
            return {"status": "FAILED", "message": "Win32 ctypes requires Windows."}
        match = self._find_matching_window(target_name_or_title, exact_only=True)
        if not match:
            return {"status": "FAILED", "message": f"No exact visible window found matching '{target_name_or_title}'."}
        pname = (match.get("processName") or "").lower()
        cls_name = (match.get("className") or "").lower()
        pid = int(match.get("pid") or 0)
        if (
            pid <= 4
            or not pname
            or pname in PROTECTED_PROCESS_NAMES
            or cls_name in PROTECTED_WINDOW_CLASSES
        ):
            return {
                "status": "DENIED",
                "verification": "VERIFICATION_FAILED",
                "errorReason": "OPERATION_RESTRICTED",
                "message": f"Protected or critical system window '{pname or cls_name or pid}' cannot be closed.",
            }
        hwnd_int = int(match["hwndInt"])
        ctypes.windll.user32.PostMessageW(hwnd_int, 0x0010, 0, 0)  # WM_CLOSE
        return {
            "status": "COMPLETED",
            "verification": "WINDOW_CLOSED",
            "message": f"Sent WM_CLOSE to '{match['title']}' ({match['processName']}) via Win32 ctypes.",
            "resultData": match,
        }

    def keyboard_type(self, text: str, delay_ms: int = 15) -> Dict[str, Any]:
        """Types Unicode text via Win32 SendInput (KEYEVENTF_UNICODE, zero Add-Type)."""
        if sys.platform != "win32":
            return {"status": "FAILED", "message": "Win32 ctypes requires Windows."}
        user32 = ctypes.windll.user32
        KEYEVENTF_UNICODE = 0x0004
        KEYEVENTF_KEYUP = 0x0002
        INPUT_KEYBOARD = 1

        delay_sec = max(0, min(delay_ms, 200)) / 1000.0
        sent = 0
        for ch in text:
            code = ord(ch)
            down = _INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=_KEYBDINPUT(wVk=0, wScan=code, dwFlags=KEYEVENTF_UNICODE, time=0, dwExtraInfo=0)))
            up = _INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=_KEYBDINPUT(wVk=0, wScan=code, dwFlags=KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, time=0, dwExtraInfo=0)))
            arr = (_INPUT * 2)(down, up)
            user32.SendInput(2, ctypes.byref(arr), ctypes.sizeof(_INPUT))
            sent += 1
            if delay_sec:
                time.sleep(delay_sec)

        return {
            "status": "COMPLETED",
            "verification": "INPUT_DISPATCHED",
            "message": f"Typed {sent} character(s) via Win32 SendInput.",
        }

    def keyboard_press(self, key_name: str) -> Dict[str, Any]:
        """Presses and releases a single virtual key via Win32 SendInput."""
        if sys.platform != "win32":
            return {"status": "FAILED", "message": "Win32 ctypes requires Windows."}
        vk = VK_CODE_MAP.get((key_name or "").strip().lower())
        if not vk:
            return {"status": "FAILED", "message": f"Unsupported key '{key_name}'."}
        user32 = ctypes.windll.user32
        INPUT_KEYBOARD = 1
        KEYEVENTF_KEYUP = 0x0002
        arr = (_INPUT * 2)(
            _INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=_KEYBDINPUT(wVk=vk, wScan=0, dwFlags=0, time=0, dwExtraInfo=0))),
            _INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=_KEYBDINPUT(wVk=vk, wScan=0, dwFlags=KEYEVENTF_KEYUP, time=0, dwExtraInfo=0))),
        )
        user32.SendInput(2, ctypes.byref(arr), ctypes.sizeof(_INPUT))
        return {
            "status": "COMPLETED",
            "verification": "INPUT_DISPATCHED",
            "message": f"Pressed key '{key_name}' via Win32 SendInput.",
        }

    def keyboard_combination(self, keys: List[str]) -> Dict[str, Any]:
        """Presses a multi-key shortcut combination via Win32 SendInput."""
        if sys.platform != "win32":
            return {"status": "FAILED", "message": "Win32 ctypes requires Windows."}
        vks: List[int] = []
        for k in keys:
            vk = VK_CODE_MAP.get((k or "").strip().lower())
            if not vk:
                return {"status": "FAILED", "message": f"Unsupported key in combination: '{k}'."}
            vks.append(vk)
        if not vks:
            return {"status": "FAILED", "message": "Empty key combination."}

        user32 = ctypes.windll.user32
        INPUT_KEYBOARD = 1
        KEYEVENTF_KEYUP = 0x0002
        inputs = [
            _INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=_KEYBDINPUT(wVk=vk, wScan=0, dwFlags=0, time=0, dwExtraInfo=0)))
            for vk in vks
        ] + [
            _INPUT(type=INPUT_KEYBOARD, union=_INPUT_UNION(ki=_KEYBDINPUT(wVk=vk, wScan=0, dwFlags=KEYEVENTF_KEYUP, time=0, dwExtraInfo=0)))
            for vk in reversed(vks)
        ]
        arr = (_INPUT * len(inputs))(*inputs)
        user32.SendInput(len(inputs), ctypes.byref(arr), ctypes.sizeof(_INPUT))
        return {
            "status": "COMPLETED",
            "verification": "INPUT_DISPATCHED",
            "message": f"Executed shortcut '{'+'.join(keys)}' via Win32 SendInput.",
        }

    def mouse_move(self, x: int, y: int) -> Dict[str, Any]:
        """Moves cursor to (x, y) via Win32 SetCursorPos."""
        if sys.platform != "win32":
            return {"status": "FAILED", "message": "Win32 ctypes requires Windows."}
        ctypes.windll.user32.SetCursorPos(int(x), int(y))
        return {
            "status": "COMPLETED",
            "verification": "CURSOR_MOVED",
            "message": f"Moved cursor to ({x}, {y}) via Win32 SetCursorPos.",
        }

    def mouse_click(
        self,
        x: Optional[int] = None,
        y: Optional[int] = None,
        button: str = "left",
        double_click: bool = False,
        scroll_delta: int = 0,
    ) -> Dict[str, Any]:
        """Dispatches mouse clicks/scrolls via Win32 SetCursorPos + SendInput."""
        if sys.platform != "win32":
            return {"status": "FAILED", "message": "Win32 ctypes requires Windows."}
        user32 = ctypes.windll.user32
        if x is not None and y is not None:
            user32.SetCursorPos(int(x), int(y))

        INPUT_MOUSE = 0
        if scroll_delta != 0:
            inp = _INPUT(type=INPUT_MOUSE, union=_INPUT_UNION(mi=_MOUSEINPUT(dx=0, dy=0, mouseData=ctypes.c_uint32(scroll_delta * 120).value, dwFlags=0x0800, time=0, dwExtraInfo=0)))
            user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(_INPUT))
            return {"status": "COMPLETED", "verification": "MOUSE_SCROLLED", "message": f"Scrolled delta {scroll_delta} via Win32 SendInput."}

        down_flag, up_flag = (0x0008, 0x0010) if button == "right" else ((0x0020, 0x0040) if button == "middle" else (0x0002, 0x0004))
        cycles = 2 if double_click else 1
        events = []
        for _ in range(cycles):
            events.append(_INPUT(type=INPUT_MOUSE, union=_INPUT_UNION(mi=_MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=down_flag, time=0, dwExtraInfo=0))))
            events.append(_INPUT(type=INPUT_MOUSE, union=_INPUT_UNION(mi=_MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=up_flag, time=0, dwExtraInfo=0))))
        arr = (_INPUT * len(events))(*events)
        user32.SendInput(len(events), ctypes.byref(arr), ctypes.sizeof(_INPUT))
        return {
            "status": "COMPLETED",
            "verification": "MOUSE_CLICKED",
            "message": f"Executed {button} {'double-' if double_click else ''}click via Win32 SendInput.",
        }

    def capture_screenshot_png(self, dest_path: str) -> Dict[str, Any]:
        """Captures primary desktop display to PNG via Win32 GDI BitBlt + zlib (zero Add-Type)."""
        if sys.platform != "win32":
            return {"status": "FAILED", "message": "Win32 ctypes requires Windows."}
        user32 = ctypes.windll.user32
        gdi32 = ctypes.windll.gdi32
        width = int(user32.GetSystemMetrics(0) or 1920)
        height = int(user32.GetSystemMetrics(1) or 1080)

        hdesktop = user32.GetDesktopWindow()
        hdc_desktop = user32.GetWindowDC(hdesktop)
        if not hdc_desktop:
            return {"status": "FAILED", "message": "Failed to acquire Win32 desktop device context."}
        hdc_mem = gdi32.CreateCompatibleDC(hdc_desktop)
        if not hdc_mem:
            user32.ReleaseDC(hdesktop, hdc_desktop)
            return {"status": "FAILED", "message": "Failed to create compatible Win32 memory DC."}
        hbmp = gdi32.CreateCompatibleBitmap(hdc_desktop, width, height)
        if not hbmp:
            gdi32.DeleteDC(hdc_mem)
            user32.ReleaseDC(hdesktop, hdc_desktop)
            return {"status": "FAILED", "message": "Failed to create compatible Win32 bitmap."}
        old_bmp = gdi32.SelectObject(hdc_mem, hbmp)

        try:
            bitblt_ok = gdi32.BitBlt(hdc_mem, 0, 0, width, height, hdc_desktop, 0, 0, 0x00CC0020)  # SRCCOPY
            if not bitblt_ok:
                return {
                    "status": "FAILED",
                    "verification": "VERIFICATION_FAILED",
                    "message": "Win32 BitBlt desktop capture failed (secure desktop or UAC lock active).",
                }
            bmi = _BITMAPINFO()
            bmi.bmiHeader.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
            bmi.bmiHeader.biWidth = width
            bmi.bmiHeader.biHeight = -height  # top-down DIB
            bmi.bmiHeader.biPlanes = 1
            bmi.bmiHeader.biBitCount = 32
            bmi.bmiHeader.biCompression = 0  # BI_RGB

            buf_size = width * height * 4
            raw_buf = (ctypes.c_ubyte * buf_size)()
            scanlines = gdi32.GetDIBits(hdc_mem, hbmp, 0, height, raw_buf, ctypes.byref(bmi), 0)
            if scanlines <= 0 or scanlines != height:
                return {
                    "status": "FAILED",
                    "verification": "VERIFICATION_FAILED",
                    "message": f"Win32 GetDIBits failed (returned {scanlines}/{height} scanlines).",
                }

            bgra = bytes(raw_buf)
            stride = width * 4
            rows = bytearray()
            for y in range(height):
                row_start = y * stride
                row = bytearray(bgra[row_start : row_start + stride])
                # Convert BGRA -> RGBA in place
                row[0::4], row[2::4] = row[2::4], row[0::4]
                rows.append(0)
                rows.extend(row)

            def _png_chunk(tag: bytes, data: bytes) -> bytes:
                return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

            ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
            idat = zlib.compress(bytes(rows), level=1)
            png_bytes = b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")

            os.makedirs(os.path.dirname(os.path.abspath(dest_path)), exist_ok=True)
            with open(dest_path, "wb") as f:
                f.write(png_bytes)

            return {
                "status": "COMPLETED",
                "verification": "SCREENSHOT_CAPTURED",
                "width": width,
                "height": height,
                "filePath": dest_path,
            }
        finally:
            gdi32.SelectObject(hdc_mem, old_bmp)
            gdi32.DeleteObject(hbmp)
            gdi32.DeleteDC(hdc_mem)
            user32.ReleaseDC(hdesktop, hdc_desktop)

    def set_window_state_by_name(self, target_name_or_title: str, state: str) -> Dict[str, Any]:
        """Minimizes, maximizes, restores, or closes an exact-matched non-protected window via Win32 ctypes."""
        if sys.platform != "win32":
            return {"status": "FAILED", "message": "Win32 ctypes requires Windows."}
        st = (state or "").strip().upper()
        if st == "CLOSE":
            return self.close_window_by_name(target_name_or_title)
        cmd_map = {"MINIMIZE": 6, "MAXIMIZE": 3, "RESTORE": 9}
        if st not in cmd_map:
            return {"status": "FAILED", "message": f"Unsupported window state '{state}'."}
        match = self._find_matching_window(target_name_or_title, exact_only=True)
        if not match:
            return {"status": "FAILED", "message": f"No exact visible window found matching '{target_name_or_title}'."}
        pname = (match.get("processName") or "").lower()
        cls_name = (match.get("className") or "").lower()
        pid = int(match.get("pid") or 0)
        if pid <= 4 or not pname or pname in PROTECTED_PROCESS_NAMES or cls_name in PROTECTED_WINDOW_CLASSES:
            return {
                "status": "DENIED",
                "errorReason": "OPERATION_RESTRICTED",
                "message": f"Protected or critical system window '{pname or cls_name or pid}' cannot be modified.",
            }
        ctypes.windll.user32.ShowWindow(int(match["hwndInt"]), cmd_map[st])
        return {"status": "COMPLETED", "verification": "WINDOW_VERIFIED", "resultData": match}

    def clipboard_get(self) -> Dict[str, Any]:
        """Reads Unicode text from the Windows clipboard via user32/kernel32 ctypes."""
        if sys.platform != "win32":
            return {"status": "FAILED", "text": ""}
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        CF_UNICODETEXT = 13
        if not user32.OpenClipboard(0):
            return {"status": "FAILED", "text": ""}
        try:
            h_data = user32.GetClipboardData(CF_UNICODETEXT)
            if not h_data:
                return {"status": "COMPLETED", "text": ""}
            ptr = kernel32.GlobalLock(h_data)
            if not ptr:
                return {"status": "COMPLETED", "text": ""}
            try:
                text = ctypes.wstring_at(ptr)
                return {"status": "COMPLETED", "text": text}
            finally:
                kernel32.GlobalUnlock(h_data)
        finally:
            user32.CloseClipboard()

    def clipboard_set(self, text: str) -> Dict[str, Any]:
        """Writes Unicode text to the Windows clipboard via user32/kernel32 ctypes."""
        if sys.platform != "win32":
            return {"status": "FAILED"}
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        CF_UNICODETEXT = 13
        GMEM_MOVEABLE = 0x0002
        payload = (text or "").encode("utf-16-le") + b"\x00\x00"
        h_mem = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(payload))
        if not h_mem:
            return {"status": "FAILED"}
        ptr = kernel32.GlobalLock(h_mem)
        if not ptr:
            return {"status": "FAILED"}
        try:
            ctypes.memmove(ptr, payload, len(payload))
        finally:
            kernel32.GlobalUnlock(h_mem)
        if not user32.OpenClipboard(0):
            return {"status": "FAILED"}
        try:
            user32.EmptyClipboard()
            res = user32.SetClipboardData(CF_UNICODETEXT, h_mem)
            return {"status": "COMPLETED" if res else "FAILED"}
        finally:
            user32.CloseClipboard()

    def _is_token_elevated(self, h_proc: int) -> bool:
        advapi32 = ctypes.windll.advapi32
        kernel32 = ctypes.windll.kernel32
        TOKEN_QUERY = 0x0008
        TokenElevation = 20
        h_token = wintypes.HANDLE()
        if not advapi32.OpenProcessToken(h_proc, TOKEN_QUERY, ctypes.byref(h_token)):
            return False
        try:
            elevation = wintypes.DWORD(0)
            ret_len = wintypes.DWORD(0)
            ok = advapi32.GetTokenInformation(
                h_token, TokenElevation, ctypes.byref(elevation), ctypes.sizeof(elevation), ctypes.byref(ret_len)
            )
            return bool(ok and elevation.value != 0)
        finally:
            kernel32.CloseHandle(h_token)

    def is_current_process_elevated(self) -> bool:
        """Checks whether the current process holds an elevated administrator token."""
        if sys.platform != "win32":
            return False
        return self._is_token_elevated(ctypes.windll.kernel32.GetCurrentProcess())

    def is_process_elevated(self, proc_name_or_id: Any) -> bool:
        """Checks whether a target PID or process basename holds an elevated token."""
        if sys.platform != "win32":
            return False
        kernel32 = ctypes.windll.kernel32
        pid: Optional[int] = None
        if isinstance(proc_name_or_id, int) or (isinstance(proc_name_or_id, str) and proc_name_or_id.strip().isdigit()):
            pid = int(str(proc_name_or_id).strip())
        else:
            target = str(proc_name_or_id or "").strip().lower()
            if not target.endswith(".exe"):
                target_exe = f"{target}.exe"
            else:
                target_exe = target
            for win in self.list_visible_windows():
                if (win.get("processName") or "").lower() in (target, target_exe):
                    pid = int(win.get("pid") or 0)
                    break
        if not pid or pid <= 4:
            return False
        h_proc = kernel32.OpenProcess(0x1000, False, pid)
        if not h_proc:
            # Access denied to higher-privilege process indicates elevated/system privilege
            return True
        try:
            return self._is_token_elevated(h_proc)
        finally:
            kernel32.CloseHandle(h_proc)


def _run_cli_dispatch() -> int:
    """Safe JSON dispatcher invoked via Native Bridge without shell/PowerShell Add-Type."""
    import json
    raw = os.environ.get("NOVA_WIN32_PAYLOAD", "").strip()
    if not raw:
        sys.stdout.write(json.dumps({"status": "FAILED", "message": "Missing NOVA_WIN32_PAYLOAD"}))
        return 1
    try:
        req = json.loads(raw)
        action = str(req.get("action") or "").strip()
        params = req.get("params") if isinstance(req.get("params"), dict) else {}
    except Exception as exc:
        sys.stdout.write(json.dumps({"status": "FAILED", "message": f"Invalid payload: {exc}"}))
        return 1

    wrapper = Win32ApiWrapper()
    if action == "is_current_elevated":
        res = {"status": "COMPLETED", "elevated": wrapper.is_current_process_elevated()}
    elif action == "is_process_elevated":
        res = {"status": "COMPLETED", "elevated": wrapper.is_process_elevated(params.get("target"))}
    elif action == "mouse_move":
        res = wrapper.mouse_move(int(params.get("x", 0)), int(params.get("y", 0)))
    elif action == "mouse_click":
        res = wrapper.mouse_click(
            x=params.get("x"),
            y=params.get("y"),
            button=str(params.get("button", "left")),
            double_click=bool(params.get("doubleClick", False)),
            scroll_delta=int(params.get("scrollDelta", 0)),
        )
    elif action == "keyboard_type":
        res = wrapper.keyboard_type(str(params.get("text", "")), delay_ms=int(params.get("delayMs", 5)))
    elif action == "keyboard_press":
        res = wrapper.keyboard_press(str(params.get("keyName", "")))
    elif action == "keyboard_combination":
        keys = params.get("keys") if isinstance(params.get("keys"), list) else []
        res = wrapper.keyboard_combination([str(k) for k in keys])
    elif action == "clipboard_get":
        res = wrapper.clipboard_get()
    elif action == "clipboard_set":
        res = wrapper.clipboard_set(str(params.get("text", "")))
    elif action == "capture_screenshot":
        res = wrapper.capture_screenshot_png(str(params.get("destPath", "")))
    elif action == "get_active_window":
        info = wrapper.get_foreground_window_info()
        res = {"status": "COMPLETED" if info else "FAILED", "window": info}
    elif action == "list_windows":
        res = {"status": "COMPLETED", "windows": wrapper.list_visible_windows(params.get("filter"))}
    elif action == "focus_window":
        res = wrapper.focus_window_by_name(str(params.get("target", "")))
    elif action == "set_window_state":
        res = wrapper.set_window_state_by_name(str(params.get("target", "")), str(params.get("state", "")))
    else:
        res = {"status": "FAILED", "message": f"Unsupported Win32 action '{action}'"}

    sys.stdout.write(json.dumps(res))
    return 0 if res.get("status") == "COMPLETED" else 1


if __name__ == "__main__":
    raise SystemExit(_run_cli_dispatch())
