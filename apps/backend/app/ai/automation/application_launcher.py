"""Legacy Automation Application Launcher delegating strictly to hardened allowlist & ServerApprovalManager."""

import os
from typing import Any, List, Optional
import structlog

from app.ai.automation.models import WindowInfo
from app.ai.desktop_automation.application_launcher import ApplicationLauncher as HardenedLauncher
from app.ai.desktop_automation.security_engine import SecurityEngine

logger = structlog.get_logger("application_launcher")


class ApplicationLauncher:
    """Launches desktop software applications strictly via allowlist and ServerApprovalManager."""

    def __init__(self) -> None:
        self._hardened = HardenedLauncher()
        self._security = SecurityEngine()

    async def launch(
        self,
        app_name_or_path: str,
        args: Any = None,
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> WindowInfo:
        """Launch allowlisted application after server approval."""
        self._security.enforce_security_check(
            action_name="open_application",
            approval_token=approval_token,
            arguments={"app_name": app_name_or_path, "args": args},
            user_id=user_id,
            require_approval=True,
        )
        arg_list: Optional[List[str]]
        if isinstance(args, (list, tuple)):
            arg_list = [str(a) for a in args]
        elif args:
            arg_list = [str(args)]
        else:
            arg_list = None
        app_info = self._hardened.launch_application(app_name_or_path, arg_list)
        logger.info("Launched allowlisted desktop application", app=app_name_or_path, pid=app_info.process_id)
        return WindowInfo(
            handle=app_info.process_id,
            title=app_info.name,
            process_name=os.path.basename(app_info.executable_path or f"{app_info.name}.exe"),
            pid=app_info.process_id,
            x=100,
            y=100,
            width=1024,
            height=768,
            is_active=app_info.is_running,
        )
