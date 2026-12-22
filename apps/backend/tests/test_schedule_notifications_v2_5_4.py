"""Focused tests for Nova V2.5.4: User-Scoped Schedule Notifications & Run Controls."""

import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
import uuid

from fastapi.testclient import TestClient
import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.ai.automation.browser_workflow import BrowserWorkflowExecutor
from app.ai.automation.proactive_scheduler import ProactiveSchedulerService
from app.ai.kernel.durable_checkpoint_store import DurableCheckpointStore
from app.database.base import Base
from app.database.models.schedule_model import ScheduleType, ScheduledRunStatus, ScheduledTaskModel
from app.database.session import get_db
from app.identity.infrastructure.security import create_access_token
from app.intelligence.unified_tool_registry import ToolExecutionResult
from app.main import app
from app.security.approval_manager import approval_manager
from app.websocket.router import manager as ws_manager


@pytest.fixture(autouse=True)
def _reset_singletons():
    BrowserWorkflowExecutor.reset_instance()
    ProactiveSchedulerService.reset_instance()
    yield
    BrowserWorkflowExecutor.reset_instance()
    ProactiveSchedulerService.reset_instance()


class _FakeWebSocketConnection:
    def __init__(self, user_id: str) -> None:
        self.connection_id = uuid.uuid4()
        self.user_id = user_id
        self.is_connected = True
        self.subscriptions = set()
        self.sent = []

    async def send_json(self, payload: dict) -> None:
        self.sent.append(payload)

    async def close(self) -> None:
        self.is_connected = False


def _auth_headers(user_id: str) -> dict:
    tok = create_access_token(
        {
            "sub": user_id,
            "user_id": user_id,
            "role": "admin",
            "permissions": ["platform:read", "platform:write"],
        }
    )
    return {"Authorization": f"Bearer {tok}"}


@pytest.mark.asyncio
async def test_1_user_scoped_ws_delivery_and_cross_user_isolation(tmp_path: Path):
    alice_conn = _FakeWebSocketConnection("u-alice")
    bob_conn = _FakeWebSocketConnection("u-bob")
    ws_manager._connections[alice_conn.connection_id] = alice_conn
    ws_manager._connections[bob_conn.connection_id] = bob_conn

    try:
        from app.ai.automation.schedule_notifications import publish_schedule_event

        payload = await publish_schedule_event(
            "u-alice",
            "schedule.approval_required",
            schedule_id="sched_1",
            run_id="srun_1",
            workflow_id="bwf_1",
            agent_plan_id="plan_1",
            approval_id="appr_1",
            status="AWAITING_APPROVAL",
            message="Approval required.",
        )
        assert payload is not None
        assert len(alice_conn.sent) == 1
        assert len(bob_conn.sent) == 0
        sent = alice_conn.sent[0]
        assert sent["eventType"] == "schedule.approval_required"
        assert sent["scheduleId"] == "sched_1"
        assert sent["runId"] == "srun_1"
        assert sent["eventId"]
        assert sent["timestamp"]
        serialized = str(sent).lower()
        for forbidden in ("password", "cookie", "otp", "bearer"):
            assert forbidden not in serialized
    finally:
        ws_manager._connections.pop(alice_conn.connection_id, None)
        ws_manager._connections.pop(bob_conn.connection_id, None)


def test_2_lifecycle_events_run_resume_cancel_and_reconnect_resync(tmp_path: Path):
    db_url = f"sqlite+aiosqlite:///{(tmp_path / 'v254.db').as_posix()}"
    eng = create_async_engine(db_url)
    asyncio.run(_create_tables(eng))
    maker = async_sessionmaker(bind=eng, expire_on_commit=False)

    cp_store = DurableCheckpointStore(storage_dir=tmp_path / "cp")
    shared_exec = BrowserWorkflowExecutor.get_instance(checkpoint_store=cp_store)
    sched_svc = ProactiveSchedulerService(session_factory=maker)
    ProactiveSchedulerService._instance = sched_svc

    async def _override_get_db():
        async with maker() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    app.dependency_overrides[get_db] = _override_get_db

    alice_conn = _FakeWebSocketConnection("u-alice")
    bob_conn = _FakeWebSocketConnection("u-bob")
    ws_manager._connections[alice_conn.connection_id] = alice_conn
    ws_manager._connections[bob_conn.connection_id] = bob_conn

    client = TestClient(app)
    alice_hdr = _auth_headers("u-alice")
    bob_hdr = _auth_headers("u-bob")

    try:
        # CRUD + pause/resume/cancel events
        r_create = client.post(
            "/api/v1/schedules",
            headers=alice_hdr,
            json={
                "name": "UI Test",
                "goal": "navigate to https://example.com and submit form",
                "scheduleType": "DAILY",
                "scheduleExpr": "10:00",
                "timezone": "UTC",
            },
        )
        assert r_create.status_code == 201
        sid = r_create.json()["id"]
        assert client.patch(f"/api/v1/schedules/{sid}", headers=alice_hdr, json={"name": "UI Test 2"}).status_code == 200
        assert client.post(f"/api/v1/schedules/{sid}/pause", headers=alice_hdr).status_code == 200
        assert client.post(f"/api/v1/schedules/{sid}/resume", headers=alice_hdr).status_code == 200

        event_types = [e["eventType"] for e in alice_conn.sent]
        assert {"schedule.created", "schedule.updated", "schedule.paused", "schedule.resumed"}.issubset(set(event_types))
        assert len(bob_conn.sent) == 0

        # Make schedule due, poll/claim/dispatch -> AWAITING_APPROVAL -> resumeRun -> COMPLETED
        async def _make_due_and_dispatch():
            async with maker() as s:
                row = await s.get(ScheduledTaskModel, sid)
                row.next_run_at_utc = datetime.now(timezone.utc) - timedelta(seconds=5)
                await s.commit()

            async def fake_exec(name, arguments, approval_token=None, user_id=None, **kw):
                if name in ("browser_navigate", "browser_submit_form"):
                    ok, msg = approval_manager.validate_and_consume_approval(
                        approval_token, name, arguments, user_id=user_id
                    )
                    if not ok:
                        return ToolExecutionResult(success=False, tool_name=name, output=None, error=msg)
                return ToolExecutionResult(
                    success=True,
                    tool_name=name,
                    output={"title": "OK", "url": "https://example.com", "untrusted_web_content": True},
                )

            with patch.object(shared_exec.tools, "execute_tool", side_effect=fake_exec):
                res = await sched_svc.poll_and_claim_once()
                await sched_svc.dispatch_claimed_runs(run_ids=res["claimed"])
                return res["claimed"][0], fake_exec

        run_id, fake_exec = asyncio.run(_make_due_and_dispatch())

        # Cross-user run resume/cancel rejected
        assert client.post(f"/api/v1/schedules/{sid}/runs/{run_id}/resume", headers=bob_hdr).status_code == 403
        assert client.post(f"/api/v1/schedules/{sid}/runs/{run_id}/cancel", headers=bob_hdr).status_code == 403

        # Reconnect resync: API returns authoritative AWAITING_APPROVAL state
        runs_resp = client.get(f"/api/v1/schedules/{sid}/runs", headers=alice_hdr).json()
        assert runs_resp[0]["status"] == ScheduledRunStatus.AWAITING_APPROVAL.value
        appr1 = runs_resp[0]["approvalId"]

        with patch.object(shared_exec.tools, "execute_tool", side_effect=fake_exec):
            approval_manager.approve(appr1, user_id="u-alice")
            r1 = client.post(
                f"/api/v1/schedules/{sid}/runs/{run_id}/resume",
                headers=alice_hdr,
                json={"approvalToken": appr1},
            )
            assert r1.status_code == 200
            if r1.json()["status"] == "AWAITING_APPROVAL":
                appr2 = r1.json()["approvalId"]
                approval_manager.approve(appr2, user_id="u-alice")
                r2 = client.post(
                    f"/api/v1/schedules/{sid}/runs/{run_id}/resume",
                    headers=alice_hdr,
                    json={"approvalToken": appr2},
                )
                assert r2.status_code == 200
                assert r2.json()["status"] == "COMPLETED"

        all_events = [e["eventType"] for e in alice_conn.sent]
        assert "schedule.run_started" in all_events
        assert "schedule.approval_required" in all_events
        assert "schedule.workflow_resumed" in all_events
        assert len(bob_conn.sent) == 0
    finally:
        ws_manager._connections.pop(alice_conn.connection_id, None)
        ws_manager._connections.pop(bob_conn.connection_id, None)
        app.dependency_overrides.pop(get_db, None)
        asyncio.run(eng.dispose())


async def _create_tables(eng) -> None:
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
