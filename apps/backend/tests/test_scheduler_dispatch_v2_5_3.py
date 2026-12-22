"""Focused tests for Nova V2.5.3: Scheduled Agent & Browser Workflow Integration."""

from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.ai.automation.browser_workflow import (
    BrowserWorkflowExecutor,
    BrowserWorkflowState,
    BrowserWorkflowStep,
)
from app.ai.automation.proactive_scheduler import ProactiveSchedulerService
from app.ai.kernel.durable_checkpoint_store import DurableCheckpointStore
from app.database.base import Base
from app.database.models.schedule_model import (
    ScheduleStatus,
    ScheduleType,
    ScheduledRunStatus,
    ScheduledTaskModel,
    ScheduledTaskRunModel,
)
from app.intelligence.agent_execution_engine import AgentExecutionEngine
from app.intelligence.unified_tool_registry import ToolExecutionResult
from app.security.approval_manager import approval_manager


@pytest.fixture(autouse=True)
def _reset_singletons():
    BrowserWorkflowExecutor.reset_instance()
    yield
    BrowserWorkflowExecutor.reset_instance()


async def _make_db(tmp_path: Path, name: str = "v253.db"):
    eng = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / name).as_posix()}")
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    return eng, async_sessionmaker(bind=eng, expire_on_commit=False)


@pytest.mark.asyncio
async def test_1_and_3_and_4_scheduled_browser_run_and_duplicate_prevention(tmp_path: Path):
    eng, maker = await _make_db(tmp_path)
    cp_store = DurableCheckpointStore(storage_dir=tmp_path / "cp")
    shared_exec = BrowserWorkflowExecutor.get_instance(checkpoint_store=cp_store)
    now = datetime(2026, 12, 22, 10, 0, tzinfo=timezone.utc)

    async with maker() as s:
        sched = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Observe example",
            goal="extract page pricing",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="10:00",
            timezone="UTC",
            next_run_at_utc=now - timedelta(seconds=5),
        )
        s.add(sched)
        await s.commit()
        sched_id = sched.id

    calls = []

    async def fake_exec(name, arguments, approval_token=None, user_id=None, **kw):
        calls.append((name, user_id))
        return ToolExecutionResult(
            success=True,
            tool_name=name,
            output={"title": "Example", "extracted_facts": "$10", "untrusted_web_content": True},
        )

    svc = ProactiveSchedulerService(session_factory=maker, now_fn=lambda: now)
    with patch.object(shared_exec.tools, "execute_tool", side_effect=fake_exec):
        res = await svc.poll_and_claim_once()
        assert len(res["claimed"]) == 1
        run_id = res["claimed"][0]

        dispatched = await svc.dispatch_claimed_runs(run_ids=res["claimed"])
        assert dispatched == [run_id]

        # Duplicate dispatch call must not re-execute
        assert await svc.dispatch_run(run_id) is None
        assert await svc.dispatch_claimed_runs() == []

    assert len(calls) >= 1
    assert all(uid == "u-alice" for _, uid in calls)

    async with maker() as s:
        run_row = await s.get(ScheduledTaskRunModel, run_id)
        sched_row = await s.get(ScheduledTaskModel, sched_id)
        assert run_row.status == ScheduledRunStatus.COMPLETED.value
        assert run_row.agent_plan_id is not None
        assert run_row.workflow_id is not None
        assert sched_row.active_run_id is None

        wf = shared_exec.load_workflow(run_row.workflow_id, "u-alice")
        assert wf.agent_plan_id == run_row.agent_plan_id
        assert wf.state == BrowserWorkflowState.COMPLETED

    await eng.dispose()


@pytest.mark.asyncio
async def test_2_non_browser_scheduled_task_regression(tmp_path: Path):
    eng, maker = await _make_db(tmp_path)
    now = datetime(2026, 12, 22, 10, 0, tzinfo=timezone.utc)

    async with maker() as s:
        sched = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Math check",
            goal="calculate 21 * 2",
            schedule_type=ScheduleType.ONCE.value,
            schedule_expr="2026-12-22T10:00:00Z",
            timezone="UTC",
            next_run_at_utc=now - timedelta(seconds=1),
        )
        s.add(sched)
        await s.commit()

    svc = ProactiveSchedulerService(session_factory=maker, now_fn=lambda: now)
    res = await svc.poll_and_claim_once()
    run_id = res["claimed"][0]
    await svc.dispatch_claimed_runs(run_ids=[run_id])

    async with maker() as s:
        run_row = await s.get(ScheduledTaskRunModel, run_id)
        assert run_row.status == ScheduledRunStatus.COMPLETED.value
        assert run_row.agent_plan_id is not None
        assert run_row.workflow_id is None

    await eng.dispose()


@pytest.mark.asyncio
async def test_5_6_7_8_11_approval_auth_failure_cancel_and_isolation(tmp_path: Path):
    eng, maker = await _make_db(tmp_path)
    cp_store = DurableCheckpointStore(storage_dir=tmp_path / "cp")
    shared_exec = BrowserWorkflowExecutor.get_instance(checkpoint_store=cp_store)
    now = datetime(2026, 12, 22, 10, 0, tzinfo=timezone.utc)

    async with maker() as s:
        sched = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Consequential submit",
            goal="navigate to https://example.com and submit form",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="10:00",
            timezone="UTC",
            next_run_at_utc=now - timedelta(seconds=1),
        )
        s.add(sched)
        await s.commit()
        sched_id = sched.id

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

    svc = ProactiveSchedulerService(session_factory=maker, now_fn=lambda: now)
    with patch.object(shared_exec.tools, "execute_tool", side_effect=fake_exec):
        res = await svc.poll_and_claim_once()
        run_id = res["claimed"][0]
        await svc.dispatch_claimed_runs(run_ids=[run_id])

        async with maker() as s:
            run_row = await s.get(ScheduledTaskRunModel, run_id)
            sched_row = await s.get(ScheduledTaskModel, sched_id)
            assert run_row.status == ScheduledRunStatus.AWAITING_APPROVAL.value
            assert run_row.approval_id is not None
            assert sched_row.active_run_id == run_id
            appr1 = run_row.approval_id

        # Cross-user resume/cancel rejected
        with pytest.raises(PermissionError):
            await svc.resume_scheduled_run(run_id, user_id="u-bob", approval_token=appr1)
        with pytest.raises(PermissionError):
            await svc.cancel_scheduled_run(run_id, user_id="u-bob")

        # Approve step 1 and resume
        approval_manager.approve(appr1, user_id="u-alice")
        resumed1 = await svc.resume_scheduled_run(run_id, user_id="u-alice", approval_token=appr1)
        if resumed1.status == ScheduledRunStatus.AWAITING_APPROVAL.value:
            appr2 = resumed1.approval_id
            approval_manager.approve(appr2, user_id="u-alice")
            resumed2 = await svc.resume_scheduled_run(run_id, user_id="u-alice", approval_token=appr2)
            assert resumed2.status == ScheduledRunStatus.COMPLETED.value
        else:
            assert resumed1.status == ScheduledRunStatus.COMPLETED.value

        # Verify checkpoint has no raw secrets/approval tokens stored
        cp = cp_store.load_checkpoint(resumed1.workflow_id)
        assert cp is not None
        assert "password" not in str(cp.to_dict()).lower()

    # Auth pause + cancellation propagation + failure propagation
    async with maker() as s:
        s_auth = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Auth pause",
            goal="fill form user=alice",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="11:00",
            timezone="UTC",
            next_run_at_utc=now - timedelta(seconds=1),
        )
        s_fail = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Fail test",
            goal="extract page data",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="11:00",
            timezone="UTC",
            next_run_at_utc=now - timedelta(seconds=1),
        )
        s.add_all([s_auth, s_fail])
        await s.commit()
        auth_sched_id, fail_sched_id = s_auth.id, s_fail.id

    async def fake_auth_and_fail(name, arguments, approval_token=None, user_id=None, **kw):
        if name == "browser_extract":
            return ToolExecutionResult(success=False, tool_name=name, output=None, error="Target unreachable")
        if name == "browser_observe":
            return ToolExecutionResult(
                success=True,
                tool_name=name,
                output={"title": "Sign in", "url": "https://accounts.example.com/login", "bodyText": "Sign in to continue", "untrusted_web_content": True},
            )
        return ToolExecutionResult(success=True, tool_name=name, output={"title": "Login", "url": "https://accounts.example.com/login", "untrusted_web_content": True})

    with patch.object(shared_exec.tools, "execute_tool", side_effect=fake_auth_and_fail):
        res2 = await svc.poll_and_claim_once()
        await svc.dispatch_claimed_runs(run_ids=res2["claimed"])

    async with maker() as s:
        r_auth = (await s.execute(select(ScheduledTaskRunModel).where(ScheduledTaskRunModel.schedule_id == auth_sched_id))).scalar_one()
        r_fail = (await s.execute(select(ScheduledTaskRunModel).where(ScheduledTaskRunModel.schedule_id == fail_sched_id))).scalar_one()
        assert r_auth.status == ScheduledRunStatus.AWAITING_APPROVAL.value
        assert r_fail.status == ScheduledRunStatus.FAILED.value
        assert "unreachable" in (r_fail.error_summary or "").lower()
        auth_appr_id = r_auth.approval_id

    # Approve browser_fill_form -> post-action observation detects login challenge -> AWAITING_AUTH
    approval_manager.approve(auth_appr_id, user_id="u-alice")
    with patch.object(shared_exec.tools, "execute_tool", side_effect=fake_auth_and_fail):
        r_auth_paused = await svc.resume_scheduled_run(r_auth.id, user_id="u-alice", approval_token=auth_appr_id)
        assert r_auth_paused.status == ScheduledRunStatus.AWAITING_AUTH.value

    # Cancel the auth-paused run and verify workflow is CANCELLED
    cancelled = await svc.cancel_scheduled_run(r_auth.id, user_id="u-alice")
    assert cancelled.status == ScheduledRunStatus.CANCELLED.value
    assert shared_exec.load_workflow(cancelled.workflow_id, "u-alice").state == BrowserWorkflowState.CANCELLED

    await eng.dispose()


@pytest.mark.asyncio
async def test_9_and_10_restart_recovery_and_crash_window_backfill(tmp_path: Path):
    eng, maker = await _make_db(tmp_path)
    cp_store = DurableCheckpointStore(storage_dir=tmp_path / "cp")
    exec1 = BrowserWorkflowExecutor.get_instance(checkpoint_store=cp_store)
    now = datetime(2026, 12, 22, 10, 0, tzinfo=timezone.utc)

    # Case A: Crash window — checkpoint created with agent_plan_id on disk, run has agent_plan_id but workflow_id=None
    wf_crash = exec1.create_workflow(
        goal="extract summary",
        user_id="u-alice",
        steps=[
            BrowserWorkflowStep(
                step_id="bstep_1",
                tool_name="browser_observe",
                arguments={},
                description="Observe",
                idempotent=True,
                consequential=False,
            )
        ],
        agent_plan_id="plan_crash_01",
    )
    wf_crash.state = BrowserWorkflowState.RUNNING
    exec1._save_checkpoint(wf_crash)

    # Case B: Interrupted consequential step — must fail safely without blind retry
    wf_conseq = exec1.create_workflow(
        goal="submit",
        user_id="u-alice",
        steps=[
            BrowserWorkflowStep(
                step_id="bstep_1",
                tool_name="browser_submit_form",
                arguments={},
                description="Submit",
                idempotent=False,
                consequential=True,
            )
        ],
        agent_plan_id="plan_conseq_02",
    )
    wf_conseq.state = BrowserWorkflowState.RUNNING
    exec1._save_checkpoint(wf_conseq)

    async with maker() as s:
        s1 = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Crash backfill",
            goal="extract summary",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="10:00",
            timezone="UTC",
            active_run_id="srun_crash_1",
        )
        s2 = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Conseq interrupted",
            goal="submit",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="10:00",
            timezone="UTC",
            active_run_id="srun_conseq_2",
        )
        s.add_all([s1, s2])
        await s.flush()
        s.add_all(
            [
                ScheduledTaskRunModel(
                    id="srun_crash_1",
                    schedule_id=s1.id,
                    owner_user_id="u-alice",
                    idempotency_key=f"{s1.id}:1",
                    scheduled_for_utc=now,
                    status=ScheduledRunStatus.RUNNING.value,
                    agent_plan_id="plan_crash_01",
                    workflow_id=None,
                ),
                ScheduledTaskRunModel(
                    id="srun_conseq_2",
                    schedule_id=s2.id,
                    owner_user_id="u-alice",
                    idempotency_key=f"{s2.id}:2",
                    scheduled_for_utc=now,
                    status=ScheduledRunStatus.RUNNING.value,
                    agent_plan_id="plan_conseq_02",
                    workflow_id=wf_conseq.workflow_id,
                ),
            ]
        )
        await s.commit()

    # Simulate backend restart
    BrowserWorkflowExecutor.reset_instance()
    exec2 = BrowserWorkflowExecutor.get_instance(checkpoint_store=cp_store)

    async def fake_obs(name, arguments, approval_token=None, user_id=None, **kw):
        return ToolExecutionResult(
            success=True,
            tool_name=name,
            output={"title": "Recovered", "untrusted_web_content": True},
        )

    svc = ProactiveSchedulerService(session_factory=maker, now_fn=lambda: now)
    with patch.object(exec2.tools, "execute_tool", side_effect=fake_obs):
        rec = await svc.recover_interrupted_runs()
        assert set(rec) == {"srun_crash_1", "srun_conseq_2"}

    async with maker() as s:
        r1 = await s.get(ScheduledTaskRunModel, "srun_crash_1")
        r2 = await s.get(ScheduledTaskRunModel, "srun_conseq_2")
        assert r1.workflow_id == wf_crash.workflow_id
        assert r1.status == ScheduledRunStatus.COMPLETED.value
        assert r2.status == ScheduledRunStatus.FAILED.value
        assert "blocked" in (r2.error_summary or "").lower()

    await eng.dispose()
