"""User-scoped WebSocket notification publisher for V2.5.4 schedules and runs."""

from datetime import datetime, timezone
from typing import Any, Dict, Optional
import uuid

import structlog

logger = structlog.get_logger("schedule_notifications")


async def publish_schedule_event(
    user_id: str,
    event_type: str,
    *,
    schedule_id: str,
    run_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    agent_plan_id: Optional[str] = None,
    approval_id: Optional[str] = None,
    status: Optional[str] = None,
    message: Optional[str] = None,
    event_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """Publishes a sanitized, strictly user-scoped schedule event over /ws/dashboard."""
    uid = str(user_id or "").strip()
    if not uid:
        return None

    safe_msg = str(message or "").strip()[:300] if message else None
    stable_id = event_id or (
        f"{event_type}:{schedule_id}:{run_id or '-'}:{status or '-'}:{uuid.uuid4().hex[:8]}"
    )

    payload: Dict[str, Any] = {
        "type": "schedule_event",
        "channel": "schedules",
        "eventId": stable_id,
        "eventType": event_type,
        "scheduleId": schedule_id,
        "runId": run_id,
        "workflowId": workflow_id,
        "agentPlanId": agent_plan_id,
        "approvalId": approval_id,
        "status": status,
        "message": safe_msg,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }

    try:
        from app.websocket.router import manager as ws_manager

        await ws_manager.broadcast_to_user(uid, payload)
    except Exception as exc:
        logger.warning(
            "schedule_notification_dispatch_failed",
            event_type=event_type,
            schedule_id=schedule_id,
            error=str(exc),
        )
    return payload
