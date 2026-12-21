"""Plugin Bridge connecting Assistant Engine to built-in plugins (Calendar, Email, Desktop, Browser, Office, File)."""

from typing import Any, Dict, Optional
import structlog

from app.ai.desktop_automation.exceptions import ApprovalRequiredError
from app.ai.plugins.exceptions import PermissionDeniedError

logger = structlog.get_logger("assistant_plugin_bridge")


class PluginBridge:
    """Invokes capabilities across built-in plugins for personal assistant operations."""

    async def execute_plugin_capability(
        self,
        plugin_id: str,
        capability: str,
        parameters: Dict[str, Any],
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Invoke plugin capability via Plugin Engine / Gateway without swallowing security denials."""
        logger.info("PluginBridge invoking plugin capability", plugin=plugin_id, capability=capability)
        try:
            from app.ai.gateway import IAIGateway
            from app.core.dependency_container import resolve
            gateway = resolve(IAIGateway)
            return await gateway.execute_plugin(
                plugin_id,
                capability,
                parameters,
                approval_token=approval_token,
                user_id=user_id,
            )
        except (PermissionDeniedError, ApprovalRequiredError, PermissionError):
            raise
        except Exception as e:
            logger.error("Plugin Engine gateway failure", plugin=plugin_id, capability=capability, error=str(e))
            return {"success": False, "status": "failed", "plugin": plugin_id, "capability": capability, "error": str(e)}
