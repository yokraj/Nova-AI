"""File Plugin providing local file reading, writing, directory listing, and file info."""

import os
from app.ai.plugins.models import PermissionType, RiskLevel
from app.ai.plugins.sdk.context import PluginContext
from app.ai.plugins.sdk.decorators import capability, nova_plugin
from app.ai.plugins.sdk.plugin import BasePlugin
from app.ai.plugins.sdk.responses import PluginResult
from app.security.workspace_guard import WorkspaceSecurityGuard, WorkspaceSecurityException
from app.ai.desktop_automation.security_engine import SecurityEngine


@nova_plugin(
    name="File",
    version="1.0.0",
    description="Local workspace-sandboxed filesystem interaction plugin.",
    permissions=[PermissionType.FILE_SYSTEM],
)
class FilePlugin(BasePlugin):
    """Workspace-sandboxed File Plugin enforcing WorkspaceSecurityGuard & ServerApprovalManager."""

    def __init__(self) -> None:
        self._guard = WorkspaceSecurityGuard()
        self._security = SecurityEngine()

    @capability(
        name="read_file",
        description="Read text contents of a workspace file",
        voice_intents=["read file", "show file content"],
        risk_level=RiskLevel.LOW,
    )
    async def read_file(self, context: PluginContext) -> PluginResult:
        path = context.parameters.get("path", "")
        if not path:
            return PluginResult.fail("Path is required")
        try:
            resolved = self._guard.resolve_workspace_path(path)
            sensitive_names = {".env", ".env.local", ".env.production", "bridge_session.json", "secrets.json", "id_rsa"}
            if resolved.name.lower() in sensitive_names or resolved.suffix.lower() in {".pem", ".key", ".pfx", ".p12"}:
                return PluginResult.fail(f"Access Denied: Reading sensitive file '{resolved.name}' is restricted.")
            self._guard.validate_file_access(resolved)
            content = resolved.read_text(encoding="utf-8")
            return PluginResult.ok(data={"content": content, "size_bytes": len(content)})
        except (WorkspaceSecurityException, FileNotFoundError, ValueError) as sec_err:
            return PluginResult.fail(str(sec_err))
        except Exception as err:
            return PluginResult.fail(str(err))

    @capability(
        name="write_file",
        description="Write text content to a workspace file after ServerApprovalManager verification",
        voice_intents=["write file", "save file"],
        risk_level=RiskLevel.MEDIUM,
    )
    async def write_file(self, context: PluginContext) -> PluginResult:
        path = context.parameters.get("path", "")
        content = context.parameters.get("content", "")
        if not path:
            return PluginResult.fail("Path is required")
        try:
            resolved = self._guard.resolve_workspace_path(path)
            if resolved == self._guard.root_dir or resolved in self._guard.root_dir.parents:
                return PluginResult.fail("Access Denied: Cannot overwrite workspace root directory.")
            self._security.enforce_security_check(
                action_name="file_write",
                approval_token=context.approval_token,
                arguments={"path": str(resolved), "size": len(content)},
                user_id=context.user_id,
                require_approval=True,
            )
            resolved.parent.mkdir(parents=True, exist_ok=True)
            resolved.write_text(content, encoding="utf-8")
            return PluginResult.ok(data={"status": "written", "path": str(resolved), "size": len(content)})
        except Exception as err:
            return PluginResult.fail(str(err))

    @capability(
        name="list_directory",
        description="List files and directories inside a workspace folder",
        voice_intents=["list directory", "show files"],
        risk_level=RiskLevel.LOW,
    )
    async def list_directory(self, context: PluginContext) -> PluginResult:
        path = context.parameters.get("path", ".")
        try:
            resolved = self._guard.resolve_workspace_path(path)
            if not resolved.exists() or not resolved.is_dir():
                return PluginResult.fail(f"Directory not found inside workspace: '{path}'")
            items = os.listdir(resolved)
            return PluginResult.ok(data={"items": items, "count": len(items)})
        except Exception as err:
            return PluginResult.fail(str(err))

    @capability(
        name="file_info",
        description="Get size and metadata of a workspace file",
        voice_intents=["file metadata", "file info"],
        risk_level=RiskLevel.LOW,
    )
    async def file_info(self, context: PluginContext) -> PluginResult:
        path = context.parameters.get("path", "")
        if not path:
            return PluginResult.fail("Path is required")
        try:
            resolved = self._guard.resolve_workspace_path(path)
            self._guard.validate_file_access(resolved)
            stat = resolved.stat()
            return PluginResult.ok(data={"size_bytes": stat.st_size, "mtime": stat.st_mtime})
        except Exception as err:
            return PluginResult.fail(str(err))
