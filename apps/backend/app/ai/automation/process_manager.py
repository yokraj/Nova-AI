"""Process Manager enumerating processes and checking running states."""

from typing import List, Optional
import psutil
import structlog

from app.ai.automation.models import ProcessInfo
from app.ai.desktop_automation.application_launcher import ApplicationLauncher as HardenedLauncher
from app.ai.desktop_automation.security_engine import SecurityEngine

logger = structlog.get_logger("process_manager")


class ProcessManager:
    """Monitors and manages OS process states with protected-process checks and ServerApprovalManager."""

    def __init__(self) -> None:
        self._launcher = HardenedLauncher()
        self._security = SecurityEngine()

    async def list_processes(self) -> List[ProcessInfo]:
        """List active processes safely via psutil."""
        results: List[ProcessInfo] = []
        for p in psutil.process_iter(["pid", "name"]):
            try:
                results.append(ProcessInfo(pid=p.info["pid"], name=p.info["name"] or "", cpu_percent=0.0, memory_percent=0.0))
                if len(results) >= 50:
                    break
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue
        return results

    async def is_running(self, process_name: str) -> bool:
        """Check if process is active using exact name match."""
        return self._launcher.is_application_running(process_name)

    async def terminate(
        self,
        pid_or_name: str,
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> bool:
        """Terminate a non-protected process only after ServerApprovalManager verification."""
        self._security.enforce_security_check(
            action_name="close_application",
            approval_token=approval_token,
            arguments={"target": pid_or_name},
            user_id=user_id,
            require_approval=True,
        )
        logger.info("Terminating authorized process", target=pid_or_name)
        return self._launcher.terminate_application(pid_or_name)
