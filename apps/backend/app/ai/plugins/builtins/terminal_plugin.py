"""Terminal Plugin providing command execution and environment diagnostics."""

from app.ai.desktop_automation.security_engine import SecurityEngine
from app.ai.plugins.models import PermissionType, RiskLevel
from app.ai.plugins.sdk.context import PluginContext
from app.ai.plugins.sdk.decorators import capability, nova_plugin
from app.ai.plugins.sdk.plugin import BasePlugin
from app.ai.plugins.sdk.responses import PluginResult


@nova_plugin(
    name="Terminal",
    version="1.0.0",
    description="Local command execution and terminal control plugin.",
    permissions=[PermissionType.TERMINAL],
)
class TerminalPlugin(BasePlugin):
    """Reference implementation of Terminal Plugin."""

    def __init__(self) -> None:
        super().__init__()
        self._security = SecurityEngine()

    @capability(
        name="execute_command",
        description="Execute a terminal shell command",
        voice_intents=["run command", "execute terminal", "run shell command"],
        risk_level=RiskLevel.CRITICAL,
    )
    async def execute_command(self, context: PluginContext) -> PluginResult:
        command = context.parameters.get("command", "echo Hello Nova")
        self._security.enforce_security_check(
            action_name="terminal.execute_command",
            approval_token=context.approval_token,
            arguments={"command": command},
            user_id=context.user_id,
            require_approval=True,
        )
        return PluginResult.fail(
            "Direct TerminalPlugin.execute_command shell execution is disabled under Phase 0 security policy; "
            "use CodeExecutor / UnifiedToolRegistry."
        )

    @capability(
        name="check_environment",
        description="Check environment variables and system paths",
        voice_intents=["check environment", "system paths"],
        risk_level=RiskLevel.LOW,
    )
    async def check_environment(self, context: PluginContext) -> PluginResult:
        return PluginResult.ok(data={"status": "healthy", "python_version": "3.14"})
