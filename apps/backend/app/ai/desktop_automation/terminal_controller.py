"""Terminal Controller orchestrating PowerShell, CMD, Bash, and SSH terminal execution.
"""

from typing import Any, Dict
from app.ai.desktop_automation.interfaces import ITerminalController
from app.ai.desktop_automation.models import TerminalSession


class TerminalController(ITerminalController):
    """Orchestrates PowerShell, CMD, Bash, and SSH terminal command execution and pipelines."""

    def __init__(self) -> None:
        self._session = TerminalSession(shell_type="powershell")

    async def execute_command(self, command: str, shell: str = "powershell") -> Dict[str, Any]:
        """Disabled legacy shell execution path under Phase 0.2 security policy."""
        raise PermissionError(
            "Security Policy: Legacy desktop_automation TerminalController is disabled. "
            "Route approved commands through CodeExecutor and UnifiedToolRegistry."
        )
