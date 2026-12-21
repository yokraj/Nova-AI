"""Permission Manager intercepting dangerous automation actions and delegating to Safety Engine."""

from typing import Any, Dict, List, Optional
import structlog

from app.ai.automation.configuration import AutomationConfiguration
from app.ai.automation.exceptions import AutomationSafetyError

logger = structlog.get_logger("permission_manager")


class AutomationPermissionManager:
    """Evaluates security permissions and intercepts dangerous automation actions (payments, file deletion, purchases, system settings, software installation)."""

    DANGEROUS_ACTIONS: List[str] = [
        "payment",
        "make_payment",
        "delete_file",
        "delete_directory",
        "purchase",
        "buy_now",
        "change_system_setting",
        "install_software",
        "format_drive",
    ]

    def __init__(self, config: Optional[AutomationConfiguration] = None) -> None:
        self.config = config or AutomationConfiguration()

    async def verify_permission(self, action_name: str, parameters: Dict[str, Any]) -> bool:
        """Verify whether action is safe to execute or requires human approval."""
        action_clean = action_name.lower().strip()

        is_dangerous = any(d in action_clean for d in self.DANGEROUS_ACTIONS)
        if is_dangerous:
            logger.warning("Dangerous automation action intercepted", action=action_name)
            raise AutomationSafetyError(
                f"Security Policy: Dangerous action '{action_name}' requires explicit ServerApprovalManager verification."
            )

        return True


PermissionManager = AutomationPermissionManager

