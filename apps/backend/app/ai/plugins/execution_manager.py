"""Execution Manager orchestrating capability calls with permissions, sandbox, and learning integration."""

from typing import Any, Dict, Optional, Tuple
import structlog

from app.ai.plugins.capability_registry import CapabilityRegistry
from app.ai.plugins.exceptions import PermissionDeniedError, PluginExecutionError, PluginNotFoundError
from app.ai.plugins.models import ExecutionRequest, ExecutionResult, PluginCapability, PluginStatus, RiskLevel
from app.ai.plugins.permission_manager import PermissionManager
from app.ai.plugins.plugin_registry import PluginRegistry
from app.ai.plugins.sandbox import PluginSandbox
from app.ai.plugins.sdk.context import PluginContext
from app.ai.plugins.sdk.permissions import is_dangerous
from app.core.dependency_container import resolve
from app.ai.gateway import IAIGateway
from app.security.approval_manager import approval_manager

logger = structlog.get_logger("execution_manager")

_SELF_CONSUMING_CAPABILITIES = {
    ("desktop", "launch_app"),
    ("desktop", "control_window"),
    ("desktop", "move_mouse"),
    ("desktop", "keyboard_input"),
    ("file", "write_file"),
    ("browser", "open_url"),
    ("browser", "click_element"),
    ("browser", "fill_form"),
    ("browser", "take_screenshot"),
    ("terminal", "execute_command"),
    ("email", "send_email"),
}


class ExecutionManager:
    """Orchestrates plugin execution: permission check -> sandbox execution -> learning engine update."""

    def __init__(
        self,
        registry: Optional[PluginRegistry] = None,
        capability_registry: Optional[CapabilityRegistry] = None,
        permission_manager: Optional[PermissionManager] = None,
        sandbox: Optional[PluginSandbox] = None,
    ) -> None:
        self.registry = registry or PluginRegistry()
        self.capabilities = capability_registry or CapabilityRegistry()
        self.permissions = permission_manager or PermissionManager()
        self.sandbox = sandbox or PluginSandbox()

    def _resolve_capability_security(
        self,
        plugin_id: str,
        capability_name: str,
        cap_obj: PluginCapability,
        safe_params: Dict[str, Any],
    ) -> Tuple[bool, str, Dict[str, Any]]:
        """Maps a plugin capability call to its canonical ServerApprovalManager tool_name and arguments."""
        from app.security.workspace_guard import WorkspaceSecurityGuard

        pid = (plugin_id or "").lower().strip()
        cap = (capability_name or "").lower().strip()

        if (pid, cap) == ("desktop", "launch_app"):
            return (
                True,
                "open_application",
                {"app_name": safe_params.get("app_name", "notepad"), "args": safe_params.get("args")},
            )
        if (pid, cap) == ("desktop", "control_window"):
            from app.ai.automation.models import WindowAction

            raw_act = str(safe_params.get("action", "maximize")).lower()
            win_act = WindowAction(raw_act) if raw_act in {a.value for a in WindowAction} else WindowAction.MAXIMIZE
            return (
                True,
                "close_window" if win_act == WindowAction.CLOSE else "desktop_action",
                {"target": str(safe_params.get("target", "active")), "action": win_act.value},
            )
        if (pid, cap) == ("desktop", "move_mouse"):
            return (
                True,
                "mouse_click",
                {"x": int(safe_params.get("x", 100)), "y": int(safe_params.get("y", 100)), "button": "left"},
            )
        if (pid, cap) == ("desktop", "keyboard_input"):
            return (
                True,
                "keyboard_type",
                {"text": str(safe_params.get("text", ""))},
            )
        if (pid, cap) == ("file", "write_file"):
            raw_path = safe_params.get("path", "")
            content = safe_params.get("content", "")
            resolved_str = str(WorkspaceSecurityGuard().resolve_workspace_path(raw_path)) if raw_path else ""
            return (
                True,
                "file_write",
                {"path": resolved_str, "size": len(content)},
            )
        if (pid, cap) == ("browser", "open_url"):
            return (True, "open_url", {"url": safe_params.get("url", "https://nova.ai")})
        if (pid, cap) == ("browser", "click_element"):
            return (
                True,
                "browser_action",
                {"action": "click_element", "selector": safe_params.get("selector", "button")},
            )
        if (pid, cap) == ("browser", "fill_form"):
            return (True, "fill_form", {"fields": safe_params.get("fields", {})})
        if (pid, cap) == ("browser", "take_screenshot"):
            filename = safe_params.get("filename", "screenshots/browser_screenshot.png")
            resolved_fn = str(WorkspaceSecurityGuard().resolve_workspace_path(filename))
            return (True, "capture_screenshot", {"filename": resolved_fn})
        if (pid, cap) == ("terminal", "execute_command"):
            return (
                True,
                "terminal.execute_command",
                {"command": safe_params.get("command", "echo Hello Nova")},
            )
        if (pid, cap) == ("email", "send_email"):
            return (
                True,
                "email.send_email",
                {
                    "to": safe_params.get("to", "recipient@example.com"),
                    "subject": safe_params.get("subject", "Nova AI Report"),
                },
            )

        requires_approval = (
            any(is_dangerous(p) for p in cap_obj.required_permissions)
            or cap_obj.risk_level in (RiskLevel.HIGH, RiskLevel.CRITICAL)
        )
        return (requires_approval, f"{pid}.{cap}", safe_params)

    async def execute_capability(
        self,
        plugin_id: str,
        capability_name: str,
        parameters: Dict[str, Any],
        agent_id: str = "system",
        mission_id: Optional[str] = None,
        timeout_seconds: float = 30.0,
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> ExecutionResult:
        """Execute a capability safely."""
        spec = self.registry.get_plugin(plugin_id)
        if not spec:
            raise PluginNotFoundError(f"Plugin '{plugin_id}' not found.")

        if spec.status != PluginStatus.ENABLED:
            raise PluginExecutionError(f"Plugin '{plugin_id}' is not in ENABLED state (current: {spec.status.value}).")

        found = self.capabilities.find_capability(capability_name, plugin_id=plugin_id)
        if not found:
            raise PluginNotFoundError(f"Capability '{capability_name}' not found on plugin '{plugin_id}'.")

        _, cap_obj = found

        # 1. Fail-closed permission verification via ServerApprovalManager
        safe_params = dict(parameters or {})
        safe_params.pop("is_approved", None)
        safe_params.pop("approved", None)
        effective_token = approval_token if isinstance(approval_token, str) and approval_token.strip() else safe_params.pop("approval_token", None)
        safe_params.pop("approval_token", None)
        effective_user = user_id if user_id is not None else safe_params.pop("user_id", None)
        safe_params.pop("user_id", None)

        requires_approval, resolved_tool_name, approval_args = self._resolve_capability_security(
            plugin_id=plugin_id,
            capability_name=capability_name,
            cap_obj=cap_obj,
            safe_params=safe_params,
        )

        await self.permissions.verify_permissions(
            plugin_id=plugin_id,
            required_permissions=cap_obj.required_permissions,
            mission_id=mission_id,
            approval_token=effective_token,
            user_id=effective_user,
            tool_name=resolved_tool_name,
            parameters=approval_args,
            require_approval=requires_approval,
        )

        instance = self.registry.get_instance(plugin_id)
        if not instance:
            raise PluginExecutionError(f"Plugin instance '{plugin_id}' is not loaded.")

        key_pair = ((plugin_id or "").lower().strip(), (capability_name or "").lower().strip())
        if requires_approval and key_pair not in _SELF_CONSUMING_CAPABILITIES:
            ok, msg = approval_manager.validate_and_consume_approval(
                approval_token=effective_token,
                tool_name=resolved_tool_name,
                arguments=approval_args,
                user_id=effective_user,
            )
            if not ok:
                raise PermissionDeniedError(
                    f"Capability '{plugin_id}.{capability_name}' denied: {msg}"
                )

        # 2. Build context and execution request
        from app.security.workspace_guard import WorkspaceSecurityGuard
        context = PluginContext(
            agent_id=agent_id,
            mission_id=mission_id,
            workspace_path=str(WorkspaceSecurityGuard().root_dir),
            parameters=safe_params,
            approval_token=effective_token,
            user_id=effective_user,
        )
        request = ExecutionRequest(
            plugin_id=plugin_id,
            capability=capability_name,
            parameters=safe_params,
            agent_id=agent_id,
            mission_id=mission_id,
            timeout_seconds=timeout_seconds,
        )

        # 3. Sandbox execution
        async def _run():
            return await instance.execute_capability(capability_name, context)

        exec_res = await self.sandbox.execute(request, _run)

        # Extract data from inner PluginResult if returned
        if exec_res.success and hasattr(exec_res.data, "success"):
            inner = exec_res.data
            exec_res.success = inner.success
            exec_res.data = inner.data
            exec_res.error = inner.error

        # 4. Continuous Learning Integration (feed result to Learning Engine if mission_id present)
        if mission_id:
            await self._feed_learning(mission_id, plugin_id, capability_name, exec_res)

        return exec_res

    async def _feed_learning(
        self,
        mission_id: str,
        plugin_id: str,
        capability: str,
        res: ExecutionResult,
    ) -> None:
        """Inform Learning Engine of plugin capability execution outcome."""
        try:
            gateway = resolve(IAIGateway)
            await gateway.learn_from_mission(
                mission_id=mission_id,
                mission_result={
                    "goal": f"Execute plugin capability {plugin_id}.{capability}",
                    "status": "success" if res.success else "failed",
                    "duration_seconds": res.execution_time_seconds,
                    "agents_used": [res.plugin_id],
                },
            )
        except Exception:
            pass
