"""Automation Runtime facade orchestrating Desktop and Browser Controllers, Permissions, Metrics, and Pipeline."""

from typing import Any, Dict, List, Optional
import time
import structlog

from app.ai.automation.cache import AutomationCache
from app.ai.automation.automation_pipeline import AutomationPipeline
from app.ai.automation.browser_controller import BrowserController
from app.ai.automation.configuration import AutomationConfiguration
from app.ai.automation.desktop_controller import DesktopController
from app.ai.automation.health import AutomationHealthMonitor
from app.ai.automation.interfaces import IAutomationRuntime
from app.ai.automation.metrics import AutomationMetricsTracker
from app.ai.automation.models import (
    ActionType,
    AutomationHealth,
    AutomationMetrics,
    AutomationRequest,
    AutomationResult,
)
from app.ai.automation.permission_manager import AutomationPermissionManager

logger = structlog.get_logger("automation_runtime")


class AutomationRuntime(IAutomationRuntime):
    """Central facade runtime orchestrating Desktop and Browser automation controllers."""

    def __init__(
        self,
        config: Optional[AutomationConfiguration] = None,
        provider: Any = None,
    ) -> None:
        self.config = config or AutomationConfiguration()
        self.provider = provider
        self.desktop = DesktopController()
        self.browser = BrowserController(provider=self.provider)
        self.permissions = AutomationPermissionManager(config=self.config)
        self.metrics = AutomationMetricsTracker()
        self.health_monitor = AutomationHealthMonitor()
        self.cache = AutomationCache()
        self.pipeline = AutomationPipeline(runtime=self)

    async def execute_automation(
        self,
        request: AutomationRequest,
        approval_token: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> AutomationResult:
        """Process automation request across Desktop or Browser drivers with ServerApprovalManager gating."""
        start_time = time.perf_counter()
        logger.info("Executing automation request", id=request.request_id, type=request.action_type, name=request.action_name)

        try:
            # 1. Canonical authorization & single-use token validation without double consumption
            from app.ai.desktop_automation.security_engine import SecurityEngine
            from app.ai.desktop_automation.exceptions import ApprovalRequiredError
            from app.security.approval_manager import approval_manager

            safe_params = dict(request.parameters or {})
            safe_params.pop("is_approved", None)
            safe_params.pop("approved", None)
            token = approval_token or safe_params.get("approval_token")

            if request.action_type == ActionType.DESKTOP and request.action_name == "launch":
                app = safe_params.get("app", "notepad.exe")
                launch_args = safe_params.get("args")
                # Non-consuming pre-flight verification aligned with ApplicationLauncher.launch arguments;
                # atomic single-use consumption happens once at ApplicationLauncher.launch boundary.
                ok, val_msg = approval_manager.verify_approval(
                    approval_token=token,
                    tool_name="open_application",
                    arguments={"app_name": app, "args": launch_args},
                    user_id=user_id,
                )
                if not ok:
                    raise ApprovalRequiredError(f"Approval validation failed: {val_msg}")
            elif request.action_type == ActionType.BROWSER and request.action_name in {"navigate", "click", "fill"}:
                if request.action_name == "navigate":
                    b_tool = "open_url"
                    b_args = {"url": safe_params.get("url", "https://google.com")}
                elif request.action_name == "click":
                    b_tool = "browser_action"
                    b_args = {"action": "click_element", "selector": safe_params.get("selector", "button")}
                else:
                    b_tool = "browser_action"
                    b_args = {
                        "action": "fill_input",
                        "selector": safe_params.get("selector", "input"),
                        "value": safe_params.get("value", ""),
                    }
                ok, val_msg = approval_manager.verify_approval(
                    approval_token=token,
                    tool_name=b_tool,
                    arguments=b_args,
                    user_id=user_id,
                )
                if not ok:
                    raise ApprovalRequiredError(f"Approval validation failed: {val_msg}")
            else:
                sec_engine = SecurityEngine()
                action_key = "browser_action" if request.action_type == ActionType.BROWSER else "desktop_action"
                sec_engine.enforce_security_check(
                    action_name=action_key,
                    approval_token=token,
                    arguments={"action_type": str(request.action_type), "action_name": request.action_name, "parameters": safe_params},
                    user_id=user_id,
                    require_approval=True,
                )
            approved = True

            # 2. Dispatch action
            data: Any = None
            if request.action_type == ActionType.DESKTOP:
                self.metrics.record_action("desktop")
                if request.action_name == "launch":
                    app = safe_params.get("app", "notepad.exe")
                    data = await self.desktop.launch_application(
                        app,
                        args=safe_params.get("args"),
                        approval_token=token,
                        user_id=user_id,
                    )
                else:
                    data = {"status": "desktop_action_completed", "action": request.action_name}

            elif request.action_type == ActionType.BROWSER:
                self.metrics.record_action("browser")
                if request.action_name == "navigate":
                    url = safe_params.get("url", "https://google.com")
                    data = await self.browser.navigate_url(url, approval_token=token, user_id=user_id)
                elif request.action_name == "click":
                    selector = safe_params.get("selector", "button")
                    data = await self.browser.click_element(selector, approval_token=token, user_id=user_id)
                elif request.action_name == "fill":
                    selector = safe_params.get("selector", "input")
                    value = safe_params.get("value", "")
                    data = await self.browser.fill_input(selector, value, approval_token=token, user_id=user_id)
                else:
                    data = {"status": "browser_action_completed", "action": request.action_name}

            else:
                data = {"status": "action_completed", "name": request.action_name}

            duration = time.perf_counter() - start_time
            self.metrics.record_success(duration)

            return AutomationResult(
                request_id=request.request_id,
                action_name=request.action_name,
                success=True,
                data=data,
                duration_seconds=duration,
                human_approved=approved,
            )

        except Exception as e:
            duration = time.perf_counter() - start_time
            self.metrics.record_failure()
            logger.error("Automation request failed", id=request.request_id, error=str(e))
            return AutomationResult(
                request_id=request.request_id,
                action_name=request.action_name,
                success=False,
                error=str(e),
                duration_seconds=duration,
            )

    async def get_metrics(self) -> AutomationMetrics:
        """Retrieve telemetry metrics."""
        return self.metrics.get_metrics()

    def check_health(self) -> AutomationHealth:
        """Retrieve composite health report."""
        return self.health_monitor.check_health()
