"""Terminal Controller handles powershell/cmd commands executions.
"""

import structlog
import os
from typing import Optional, Dict, Any

from app.ai.automation.interfaces import TerminalController as ITerminalController

logger = structlog.get_logger("terminal_controller")

class TerminalController(ITerminalController):
    """Spawns synchronous command executions on the host system, capturing stdout."""

    def __init__(self, provider: Any = None) -> None:
        self.provider = provider
        self._last_stdout: str = ""
        self._last_stderr: str = ""
        self._active_cwd: str = os.getcwd()

    def launch_terminal(self) -> None:
        """Disabled legacy direct terminal spawning under Phase 0.2 security policy."""
        logger.warning("Blocked legacy automation TerminalController.launch_terminal call")
        raise PermissionError(
            "Security Policy: Direct terminal spawning via legacy TerminalController is disabled. "
            "Use allowlisted UnifiedToolRegistry/CodeExecutor operations."
        )

    def execute_command(self, command: str, cwd: Optional[str] = None, env: Optional[Dict[str, str]] = None) -> str:
        """Disabled legacy shell=True execution under Phase 0.2 security policy."""
        logger.warning("Blocked legacy automation TerminalController.execute_command call", command=command)
        raise PermissionError(
            "Security Policy: Legacy TerminalController.execute_command (shell=True) is disabled. "
            "Route validated commands through CodeExecutor."
        )

    def capture_output(self) -> str:
        """Returns buffered stdout text from last execution."""
        return self._last_stdout

    def wait_for_completion(self, timeout: float) -> bool:
        """Returns execution complete status."""
        return True

    def clear_terminal(self) -> None:
        """Fires clears screen prompt instructions."""
        logger.info("Resetting/clearing terminal output buffers")
        self._last_stdout = ""
        self._last_stderr = ""

    def change_directory(self, path: str) -> None:
        """Sets target directory workspace context."""
        logger.info("Change shell directory context", path=path)
        self._active_cwd = path

    def activate_environment(self, env_path: str) -> None:
        """Appends virtual environment setups path to active command context."""
        logger.info("Activating target virtual python workspace env", path=env_path)
