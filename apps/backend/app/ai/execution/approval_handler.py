"""Approval Handler intercepting dangerous actions and enforcing ServerApprovalManager (fail-closed)."""

from typing import Optional
import structlog

from app.ai.execution.exceptions import ApprovalRequiredError
from app.ai.execution.models import ExecutionStep
from app.security.approval_manager import approval_manager

logger = structlog.get_logger("execution_approval_handler")

# Dangerous action keywords requiring mandatory human approval
DANGEROUS_ACTIONS = {
    "payment", "purchase", "delete_file", "rm_rf", "system_shutdown",
    "software_installation", "terminal_command", "send_email",
    "write_file", "launch_app", "open_url", "click_element", "fill_form",
    "control_window", "move_mouse", "keyboard_input", "execute_command",
}


class ApprovalHandler:
    """Evaluates whether an execution step requires server approval and enforces fail-closed pre-flight checks."""

    async def verify_approval(
        self,
        mission_id: str,
        step: ExecutionStep,
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> bool:
        """Non-consuming pre-flight validation against ServerApprovalManager; atomic consumption occurs at PluginEngine boundary."""
        if not step.requires_approval and not self._is_dangerous_step(step):
            return True

        logger.info("Step requires ServerApprovalManager verification", step_id=step.step_id, capability=step.capability)
        token = approval_token or (step.parameters.get("approval_token") if isinstance(step.parameters, dict) else None)
        safe_params = dict(step.parameters or {})
        safe_params.pop("is_approved", None)
        safe_params.pop("approved", None)
        safe_params.pop("approval_token", None)
        effective_user = user_id or safe_params.pop("user_id", None)

        tool_name = f"{step.plugin_id}.{step.capability}"
        bound_args = safe_params
        try:
            from app.ai.plugins.execution_manager import ExecutionManager
            from app.ai.plugins.models import PluginCapability
            _, tool_name, bound_args = ExecutionManager()._resolve_capability_security(
                plugin_id=step.plugin_id,
                capability_name=step.capability,
                cap_obj=PluginCapability(name=step.capability, description=step.name),
                safe_params=safe_params,
            )
        except Exception:
            pass

        if isinstance(token, str) and token.strip():
            ok, msg = approval_manager.verify_approval(
                approval_token=token.strip(),
                tool_name=tool_name,
                arguments=bound_args,
                user_id=effective_user,
            )
            if ok:
                return True
            raise ApprovalRequiredError(
                f"Server approval rejected for step '{step.name}' (capability: '{step.capability}'): {msg}"
            )

        pending = approval_manager.create_pending_approval(
            tool_name=tool_name,
            arguments=bound_args,
            action_description=f"Step '{step.name}' (mission '{mission_id}') requires explicit server approval.",
            user_id=effective_user,
        )
        raise ApprovalRequiredError(
            f"Human approval required for step '{step.name}' (capability: '{step.capability}'). "
            f"Server Approval ID: '{pending.approval_id}'."
        )

    def _is_dangerous_step(self, step: ExecutionStep) -> bool:
        cap_lower = step.capability.lower()
        return any(d in cap_lower for d in DANGEROUS_ACTIONS)
