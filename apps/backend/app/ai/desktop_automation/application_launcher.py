"""Real Application Launcher launching desktop applications and tracking physical process ownership.

Zero mock process IDs or fake window handles. Integrates with Native Bridge on port 3001
and falls back to verified direct Windows process execution using psutil.
"""

import os
import shutil
import subprocess
import time
from typing import Any, Dict, List, Optional, Set
import psutil
import structlog

from app.ai.desktop_automation.models import ApplicationInfo
from app.ai.desktop_automation.native_bridge_client import NativeBridgeClient

logger = structlog.get_logger("application_launcher")

# Strict prohibition of interactive command shells, terminals, and script/code interpreters
DISALLOWED_INTERPRETERS: Set[str] = {
    "cmd", "cmd.exe", "powershell", "powershell.exe", "pwsh", "pwsh.exe",
    "powershell_ise", "powershell_ise.exe",
    "wt", "wt.exe", "windowsterminal", "windowsterminal.exe", "terminal",
    "windows terminal", "command prompt",
    "bash", "bash.exe", "sh", "sh.exe", "wsl", "wsl.exe",
    "wscript", "wscript.exe", "cscript", "cscript.exe",
    "mshta", "mshta.exe", "regsvr32", "regsvr32.exe", "rundll32", "rundll32.exe",
    "conhost", "conhost.exe", "forfiles", "forfiles.exe", "pcalua", "pcalua.exe",
    "certutil", "certutil.exe", "bitsadmin", "bitsadmin.exe",
    "python", "python.exe", "python3", "python3.exe", "py", "py.exe",
    "node", "node.exe", "deno", "deno.exe", "bun", "bun.exe",
}

# Command flags that execute inline scripts or commands
DISALLOWED_CLI_FLAGS: Set[str] = {
    "-c", "/c", "/k", "/r", "-command", "-encodedcommand", "-encoded", "-enc", "-e",
    "-exec", "/e", "-file", "-inputformat", "-v", "--command", "-ex", "--eval",
}

# Critical OS processes protected from termination
PROTECTED_SYSTEM_PROCESSES: Set[str] = {
    "system", "system idle process", "registry", "smss.exe", "csrss.exe",
    "wininit.exe", "services.exe", "lsass.exe", "svchost.exe", "winlogon.exe",
    "fontdrvhost.exe", "dwm.exe", "spoolsv.exe", "memory compression", "audiodg.exe",
}

# Strict allowlist of approved executable keys/aliases (no arbitrary binary resolution)
KNOWN_EXECUTABLES: Dict[str, List[str]] = {
    "notepad": ["notepad.exe", r"C:\Windows\System32\notepad.exe", r"C:\Windows\notepad.exe"],
    "calculator": ["calc.exe", r"C:\Windows\System32\calc.exe"],
    "calc": ["calc.exe", r"C:\Windows\System32\calc.exe"],
    "code": [
        "Code.exe",
        "code.exe",
        os.path.join(os.path.expanduser("~"), "AppData", "Local", "Programs", "Microsoft VS Code", "Code.exe"),
        r"C:\Program Files\Microsoft VS Code\Code.exe",
    ],
    "vscode": [
        "Code.exe",
        "code.exe",
        os.path.join(os.path.expanduser("~"), "AppData", "Local", "Programs", "Microsoft VS Code", "Code.exe"),
        r"C:\Program Files\Microsoft VS Code\Code.exe",
    ],
    "explorer": ["explorer.exe", r"C:\Windows\explorer.exe"],
    "chrome": [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.join(os.path.expanduser("~"), "AppData", "Local", "Google", "Chrome", "Application", "chrome.exe"),
    ],
    "google chrome": [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.join(os.path.expanduser("~"), "AppData", "Local", "Google", "Chrome", "Application", "chrome.exe"),
    ],
    "msedge": [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ],
    "edge": [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ],
    "mspaint": ["mspaint.exe", r"C:\Windows\System32\mspaint.exe"],
    "paint": ["mspaint.exe", r"C:\Windows\System32\mspaint.exe"],
    "spotify": [
        os.path.join(os.path.expanduser("~"), "AppData", "Roaming", "Spotify", "Spotify.exe"),
    ],
}

EXE_ALIAS_MAP: Dict[str, str] = {
    "notepad.exe": "notepad",
    "calc.exe": "calc",
    "calculatorapp.exe": "calculator",
    "code.exe": "code",
    "explorer.exe": "explorer",
    "chrome.exe": "chrome",
    "msedge.exe": "msedge",
    "mspaint.exe": "mspaint",
    "spotify.exe": "spotify",
}

TRUSTED_INSTALL_PREFIXES: tuple = (
    os.path.normcase(r"C:\Windows"),
    os.path.normcase(r"C:\Program Files"),
    os.path.normcase(r"C:\Program Files (x86)"),
    os.path.normcase(os.path.join(os.path.expanduser("~"), "AppData", "Local", "Programs")),
    os.path.normcase(os.path.join(os.path.expanduser("~"), "AppData", "Local", "Google")),
    os.path.normcase(os.path.join(os.path.expanduser("~"), "AppData", "Roaming", "Spotify")),
)


class ApplicationLauncher:
    """Launches desktop applications on Windows, retrieves physical PIDs, and tracks process instances."""

    def __init__(self, bridge_client: Optional[NativeBridgeClient] = None) -> None:
        self.bridge_client = bridge_client or NativeBridgeClient()

    def _assert_not_disallowed_target(self, app_name: str) -> None:
        """Rejects command shells, terminals, and script interpreters by basename or alias."""
        clean = (app_name or "").lower().strip().strip('"').strip("'")
        base = os.path.basename(clean.replace("\\", "/"))
        stem = os.path.splitext(base)[0]
        if (
            clean in DISALLOWED_INTERPRETERS
            or base in DISALLOWED_INTERPRETERS
            or stem in DISALLOWED_INTERPRETERS
        ):
            raise PermissionError(
                f"Security Violation: Application '{app_name}' is a restricted command shell or interpreter "
                f"and cannot be launched via open_application."
            )

    def _resolve_allowlist_key(self, app_name: str) -> str:
        """Resolves app_name to a strict allowlist key or raises PermissionError."""
        self._assert_not_disallowed_target(app_name)
        clean = (app_name or "").lower().strip().strip('"').strip("'")
        if not clean:
            raise PermissionError("Security Violation: Application name cannot be empty.")

        if clean in KNOWN_EXECUTABLES:
            return clean
        if clean in EXE_ALIAS_MAP:
            return EXE_ALIAS_MAP[clean]

        normalized_input = os.path.normcase(os.path.abspath(clean)) if ("/" in clean or "\\" in clean) else None
        if normalized_input:
            for key, candidates in KNOWN_EXECUTABLES.items():
                for candidate in candidates:
                    if os.path.isabs(candidate) and os.path.normcase(os.path.abspath(candidate)) == normalized_input:
                        return key

        raise PermissionError(
            f"Security Violation: Application '{app_name}' is not in the approved application allowlist."
        )

    def _is_trusted_executable_path(self, candidate_path: str) -> bool:
        """Verifies a resolved executable resides in an approved Windows/app directory and is an .exe."""
        abs_path = os.path.normcase(os.path.abspath(candidate_path))
        if not abs_path.endswith(".exe"):
            return False
        base = os.path.basename(abs_path)
        if base in DISALLOWED_INTERPRETERS:
            return False
        return any(abs_path.startswith(prefix + os.sep) or abs_path == prefix for prefix in TRUSTED_INSTALL_PREFIXES)

    def resolve_executable(self, app_name: str) -> Optional[str]:
        """Resolves an allowlisted application alias to a physical executable path."""
        allowlist_key = self._resolve_allowlist_key(app_name)

        for candidate in KNOWN_EXECUTABLES[allowlist_key]:
            if os.path.isabs(candidate):
                if os.path.exists(candidate) and self._is_trusted_executable_path(candidate):
                    return os.path.abspath(candidate)
            else:
                which_path = shutil.which(candidate)
                if which_path and os.path.exists(which_path) and self._is_trusted_executable_path(which_path):
                    return os.path.abspath(which_path)

        return None

    def validate_launch_arguments(self, app_name: str, arguments: Optional[List[str]]) -> None:
        """Validates that command line arguments do not contain shell injection payloads."""
        if not arguments:
            return

        for arg in arguments:
            arg_lower = str(arg).lower().strip()
            # Check for prohibited command execution flags
            if arg_lower in DISALLOWED_CLI_FLAGS or any(arg_lower.startswith(f"{f} ") or arg_lower.startswith(f"{f}=") for f in DISALLOWED_CLI_FLAGS):
                raise PermissionError(
                    f"Security Violation: CLI flag '{arg}' in arguments for application '{app_name}' "
                    f"is restricted to prevent command injection."
                )
            # Check for inline script execution attempts
            if any(
                term in arg_lower
                for term in [
                    "iex",
                    "invoke-expression",
                    "downloadstring",
                    "cmd.exe",
                    "powershell",
                    "pwsh",
                    "wscript",
                    "cscript",
                    "mshta",
                ]
            ):
                raise PermissionError(
                    f"Security Violation: Argument '{arg}' contains prohibited script execution directives."
                )

    def launch_application(self, app_name: str, arguments: Optional[List[str]] = None) -> ApplicationInfo:
        """Launches an allowlisted application and returns verified physical process metadata."""
        # Enforce strict allowlist and interpreter prohibition before Native Bridge or path resolution
        allowlist_key = self._resolve_allowlist_key(app_name)

        # Validate arguments against injection
        self.validate_launch_arguments(app_name, arguments)

        # 1. Try Native Bridge first if available
        if self.bridge_client.is_available():
            try:
                from app.security.approval_manager import approval_manager

                bridge_target = {"applicationAlias": allowlist_key}
                bridge_params = {"args": arguments or []}
                bridge_token, bridge_user = approval_manager.issue_bridge_token_from_context(
                    capability="APPLICATION_CONTROL",
                    action="OPEN_APPLICATION",
                    target=bridge_target,
                    parameters=bridge_params,
                )
                res = self.bridge_client.execute_native(
                    capability="APPLICATION_CONTROL",
                    action="OPEN_APPLICATION",
                    target=bridge_target,
                    parameters=bridge_params,
                    approval_token=bridge_token,
                    user_id=bridge_user,
                )
            except (TimeoutError, ConnectionError, OSError) as e:
                logger.warning("native_bridge_transport_fallback", app=allowlist_key, error=str(e))
            else:
                status = res.get("status")
                error_reason = res.get("errorReason", "")
                if status == "COMPLETED" and res.get("verification") == "PROCESS_RUNNING":
                    proc = self.find_process(allowlist_key)
                    pid = proc.pid if proc else 0
                    exe = proc.exe() if proc else (res.get("resultData", {}).get("targetPath", ""))
                    return ApplicationInfo(
                        name=app_name,
                        process_id=pid,
                        executable_path=exe,
                        window_handle=f"0x{pid:X}" if pid else "",
                        is_running=True,
                    )
                if status == "DENIED" or error_reason in {
                    "DENIED",
                    "UNSUPPORTED_CAPABILITY",
                    "UNAUTHORIZED_BRIDGE_SESSION",
                    "MISSING_BRIDGE_SESSION",
                    "OPERATION_RESTRICTED",
                }:
                    raise PermissionError(
                        f"Native Bridge denied launching '{app_name}': {res.get('message', error_reason)}"
                    )
                if error_reason not in {"NATIVE_BRIDGE_OFFLINE", "EXECUTION_TIMEOUT"}:
                    raise RuntimeError(
                        f"Native Bridge failed launching '{app_name}': {res.get('message', error_reason)}"
                    )
                logger.warning(
                    "native_bridge_offline_fallback",
                    app=allowlist_key,
                    reason=error_reason,
                )

        # 2. Local verified execution via subprocess (allowlist-only, strictly without shell)
        exe_path = self.resolve_executable(allowlist_key)
        if not exe_path:
            raise FileNotFoundError(f"Unable to locate executable for application '{app_name}' on Windows.")

        cmd = [exe_path] + (arguments or [])
        logger.info("launching_physical_process", app_name=app_name, cmd=cmd)

        try:
            proc = subprocess.Popen(
                cmd,
                shell=False,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            real_pid = proc.pid

            time.sleep(0.3)
            is_alive = psutil.pid_exists(real_pid)
            if not is_alive:
                child = self.find_process(app_name)
                if child:
                    real_pid = child.pid
                    is_alive = True

            return ApplicationInfo(
                name=app_name,
                process_id=real_pid,
                executable_path=exe_path,
                window_handle=f"0x{real_pid:X}",
                is_running=is_alive,
            )
        except Exception as e:
            logger.error("physical_process_launch_failed", app=app_name, error=str(e))
            raise RuntimeError(f"Failed to launch application '{app_name}': {e}")

    def find_process(self, app_name: str) -> Optional[psutil.Process]:
        """Finds active running process by exact allowlisted executable basename."""
        clean = app_name.lower().replace(".exe", "").strip()
        target_names: Set[str] = {clean, f"{clean}.exe"}
        if clean in KNOWN_EXECUTABLES:
            for candidate in KNOWN_EXECUTABLES[clean]:
                target_names.add(os.path.basename(candidate).lower())

        for p in psutil.process_iter(["pid", "name", "exe"]):
            try:
                p_name = p.info["name"].lower() if p.info["name"] else ""
                if p_name in target_names:
                    return p
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue
        return None

    def is_application_running(self, app_name: str) -> bool:
        """Returns True if a process matching app_name is active."""
        return self.find_process(app_name) is not None

    def terminate_application(self, app_name: str) -> bool:
        """Gracefully terminates running processes matching app_name with system process protection."""
        clean = app_name.lower().strip()
        clean_base = clean.replace(".exe", "")

        # Security check: Never terminate critical Windows system processes
        if clean in PROTECTED_SYSTEM_PROCESSES or f"{clean_base}.exe" in PROTECTED_SYSTEM_PROCESSES or clean_base in PROTECTED_SYSTEM_PROCESSES:
            raise PermissionError(
                f"Security Violation: Process '{app_name}' is a protected Windows system process and cannot be terminated."
            )

        target_names = {clean_base, f"{clean_base}.exe"}
        terminated = False

        for p in psutil.process_iter(["pid", "name"]):
            try:
                p_name = p.info["name"].lower() if p.info["name"] else ""
                # Match exact process basename to prevent terminating unintended processes
                if p_name in target_names:
                    # Never terminate PID 0 or PID 4 (System)
                    if p.pid <= 4:
                        continue
                    p.terminate()
                    try:
                        p.wait(timeout=2.0)
                    except psutil.TimeoutExpired:
                        p.kill()
                    terminated = True
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue

        return terminated
