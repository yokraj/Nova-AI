"""Permission Manager evaluating permissions via ServerApprovalManager (fail-closed)."""

from typing import Any, Dict, List, Optional
import structlog

from app.ai.plugins.exceptions import PermissionDeniedError
from app.ai.plugins.models import PermissionType
from app.ai.plugins.sdk.permissions import is_dangerous
from app.security.approval_manager import approval_manager

logger = structlog.get_logger("permission_manager")


class PermissionManager:
    """Evaluates plugin permission declarations with fail-closed ServerApprovalManager enforcement."""

    def __init__(self) -> None:
        self._approved_permissions: set = set()

    async def verify_permissions(
        self,
        plugin_id: str,
        required_permissions: List[PermissionType],
        mission_id: Optional[str] = None,
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
        tool_name: Optional[str] = None,
        parameters: Optional[Dict[str, Any]] = None,
        require_approval: bool = False,
    ) -> bool:
        """Verifies required permissions. Sensitive/dangerous capabilities require valid ServerApprovalManager tokens."""
        dangerous_perms = [perm for perm in required_permissions if is_dangerous(perm)]
        if require_approval or dangerous_perms:
            perm_label = ", ".join(p.value for p in dangerous_perms) if dangerous_perms else "sensitive_capability"
            logger.info("Sensitive plugin permission requested", plugin_id=plugin_id, permission=perm_label, tool_name=tool_name)
            if not isinstance(approval_token, str) or not approval_token.strip():
                raise PermissionDeniedError(
                    f"Permission '{perm_label}' denied for plugin '{plugin_id}': "
                    f"valid ServerApprovalManager approval token required."
                )
            if not isinstance(tool_name, str) or not tool_name.strip():
                raise PermissionDeniedError(
                    f"Permission '{perm_label}' denied for plugin '{plugin_id}': "
                    f"canonical tool_name is required for ServerApprovalManager verification."
                )
            ok, msg = approval_manager.verify_approval(
                approval_token=approval_token,
                tool_name=tool_name,
                arguments=parameters or {},
                user_id=user_id,
            )
            if not ok:
                raise PermissionDeniedError(
                    f"Permission '{perm_label}' denied for plugin '{plugin_id}': {msg}"
                )

        for perm in required_permissions:
            if not is_dangerous(perm):
                self._approved_permissions.add(f"{plugin_id}:{perm.value}")

        return True

    def grant_permission(self, plugin_id: str, permission_type: PermissionType) -> None:
        """Explicitly grants non-dangerous permission only; dangerous permissions require per-action server tokens."""
        if is_dangerous(permission_type):
            raise PermissionDeniedError(
                f"Dangerous permission '{permission_type.value}' cannot be permanently cached; use ServerApprovalManager tokens."
            )
        self._approved_permissions.add(f"{plugin_id}:{permission_type.value}")

    def revoke_permission(self, plugin_id: str, permission_type: PermissionType) -> None:
        """Revoke a previously granted permission."""
        key = f"{plugin_id}:{permission_type.value}"
        self._approved_permissions.discard(key)
