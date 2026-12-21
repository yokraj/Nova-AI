"""Central Safety Engine coordinating action evaluations and approvals.
"""

import time
import structlog
from typing import Dict, Any, List, Optional
from app.ai.safety.configuration import SafetyConfiguration
from app.ai.safety.exceptions import PermissionDenied
from app.ai.safety.models import RiskLevel, RiskAssessment, ApprovalItem, AuditRecord
from app.ai.safety.risk_classifier import RiskClassifier
from app.ai.safety.policy_engine import PolicyEngine
from app.ai.safety.action_validator import ActionValidator
from app.ai.safety.permission_manager import PermissionManager
from app.ai.safety.consent_manager import ConsentManager
from app.ai.safety.approval_queue import ApprovalQueue
from app.ai.safety.approval_history import ApprovalHistory
from app.ai.safety.approval_manager import ApprovalManager
from app.ai.safety.confirmation_manager import ConfirmationManager
from app.ai.safety.audit_logger import AuditLogger
from app.ai.safety.notification_manager import NotificationManager
from app.ai.safety.event_bridge import SafetyEventBridge
from app.ai.safety.memory import SafetyMemory
from app.ai.safety.metrics import SafetyMetricsTracker
from app.ai.safety.health import SafetyHealthMonitor
from app.ai.safety.providers.mock_provider import MockSafetyProvider

logger = structlog.get_logger("safety_engine")

class SafetyEngine:
    """The central Safety & Human Approval coordinator blocking dangerous actions."""

    def __init__(self, event_bus: Any = None, memory_engine: Any = None) -> None:
        self.config = SafetyConfiguration()
        self.classifier = RiskClassifier()
        self.policy = PolicyEngine()
        self.validator = ActionValidator()
        self.permissions = PermissionManager()
        self.consent = ConsentManager()
        self.queue = ApprovalQueue()
        self.history = ApprovalHistory()
        self.manager = ApprovalManager(self.queue, self.history)
        self.confirmation = ConfirmationManager()
        self.audit = AuditLogger()
        self.notification = NotificationManager(event_bus)
        self.event_bridge = SafetyEventBridge(event_bus)
        self.memory = SafetyMemory(memory_engine)
        self.metrics = SafetyMetricsTracker()
        self.health = SafetyHealthMonitor(self.queue, self.policy, self.consent, self.audit)
        self.mock = MockSafetyProvider()

    def classify_risk(self, action: str, parameters: Dict[str, Any]) -> RiskAssessment:
        """Classifies action intent returning risk levels and reasons."""
        return self.classifier.classify(action, parameters)

    def validate_action(self, action: str, parameters: Dict[str, Any]) -> bool:
        """Runs pre-flight validation on raw action calls."""
        return self.validator.validate_action(action, parameters)

    async def check_action(self, mission_id: str, action: str, parameters: Dict[str, Any], user_id: Optional[str] = None) -> Dict[str, Any]:
        """Runs pre-flight validation and routes sensitive actions to authoritative ServerApprovalManager."""
        # 1. Block command expansions
        if not self.validate_action(action, parameters):
            self.metrics.record_violation()
            raise PermissionDenied(f"Blocked malicious command expansion pattern in action: {action}")

        # 2. Risk classification
        assessment = self.classify_risk(action, parameters)

        # 3. Always gate sensitive/high-risk actions via ServerApprovalManager (no cached consent bypass)
        requires = self.policy.requires_approval(assessment)
        if requires:
            from app.security.approval_manager import approval_manager
            safe_params = dict(parameters or {})
            safe_params.pop("is_approved", None)
            safe_params.pop("approved", None)
            pending = approval_manager.create_pending_approval(
                tool_name=action,
                arguments=safe_params,
                action_description=f"{assessment.reason} (mission: {mission_id})",
                user_id=user_id,
            )
            prompt = self.confirmation.format_prompt(action, safe_params, assessment.risk_level)
            await self.notification.notify_approval_required(pending.approval_id, prompt)
            return {
                "status": "gated",
                "approval_id": pending.approval_id,
                "risk_level": assessment.risk_level.value,
                "voice_prompt": prompt,
                "gated": True,
            }

        return {"status": "approved", "risk_level": assessment.risk_level.value, "gated": False}

    async def approve(self, approval_id: str, user_id: Optional[str] = None, is_admin: bool = False) -> bool:
        """Resolves request via ServerApprovalManager with strict fail-closed identity check."""
        from app.security.approval_manager import approval_manager
        ok, _ = approval_manager.approve(approval_id, user_id=user_id, is_admin=is_admin)
        return ok

    async def reject(self, approval_id: str, user_id: Optional[str] = None, is_admin: bool = False) -> bool:
        """Rejects request via ServerApprovalManager with strict fail-closed identity check."""
        from app.security.approval_manager import approval_manager
        ok, _ = approval_manager.reject(approval_id, user_id=user_id, is_admin=is_admin)
        return ok

    def pending_approvals(self) -> List[ApprovalItem]:
        """Lists pending approvals."""
        return self.queue.list_pending()

    def approval_history(self) -> List[ApprovalItem]:
        """Lists completed histories."""
        return self.queue.list_history()
