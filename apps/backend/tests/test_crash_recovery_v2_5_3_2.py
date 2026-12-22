"""Focused tests for Nova V2.5.3.2: Scheduled Workflow Crash Recovery Fix."""

import asyncio
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.ai.automation.browser_workflow import (
    BrowserWorkflowExecutor,
    BrowserWorkflowState,
    BrowserWorkflowStep,
)
from app.ai.automation.proactive_scheduler import ProactiveSchedulerService
from app.ai.kernel.durable_checkpoint_store import (
    DurableCheckpointStore,
    LongHorizonTaskCheckpoint,
)
from app.database.base import Base
from app.database.models.schedule_model import (
    ScheduleType,
    ScheduledRunStatus,
    ScheduledTaskModel,
    ScheduledTaskRunModel,
)
from app.intelligence.unified_tool_registry import ToolExecutionResult


@pytest.fixture(autouse=True)
def _reset_singletons():
    BrowserWorkflowExecutor.reset_instance()
    yield
    BrowserWorkflowExecutor.reset_instance()


async def _make_db(tmp_path: Path, name: str = "v2532.db"):
    eng = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / name).as_posix()}")
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    return eng, async_sessionmaker(bind=eng, expire_on_commit=False)


@pytest.mark.asyncio
async def test_1_crash_before_workflow_creation_fails_closed(tmp_path: Path):
    eng, maker = await _make_db(tmp_path)
    cp_store = DurableCheckpointStore(storage_dir=tmp_path / "cp")
    BrowserWorkflowExecutor.get_instance(checkpoint_store=cp_store)
    now = datetime(2026, 12, 22, 10, 0, tzinfo=timezone.utc)

    async with maker() as s:
        sched = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Before wf",
            goal="extract page pricing",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="10:00",
            timezone="UTC",
            active_run_id="srun_before_wf",
        )
        s.add(sched)
        await s.flush()
        s.add(
            ScheduledTaskRunModel(
                id="srun_before_wf",
                schedule_id=sched.id,
                owner_user_id="u-alice",
                idempotency_key=f"{sched.id}:1",
                scheduled_for_utc=now,
                status=ScheduledRunStatus.RUNNING.value,
                agent_plan_id="plan_no_wf_01",
                workflow_id=None,
            )
        )
        await s.commit()
        sched_id = sched.id

    svc = ProactiveSchedulerService(session_factory=maker, now_fn=lambda: now)
    recovered = await svc.recover_interrupted_runs()
    assert recovered == ["srun_before_wf"]

    async with maker() as s:
        run_row = await s.get(ScheduledTaskRunModel, "srun_before_wf")
        sched_row = await s.get(ScheduledTaskModel, sched_id)
        assert run_row.status == ScheduledRunStatus.FAILED.value
        assert "before workflow checkpoint" in (run_row.error_summary or "").lower()
        assert sched_row.active_run_id is None

    await eng.dispose()


@pytest.mark.asyncio
async def test_2_and_4_and_5_crash_after_checkpoint_recovery_by_scheduled_run_id_and_idempotency(tmp_path: Path):
    eng, maker = await _make_db(tmp_path)
    cp_store = DurableCheckpointStore(storage_dir=tmp_path / "cp")
    exec1 = BrowserWorkflowExecutor.get_instance(checkpoint_store=cp_store)
    now = datetime(2026, 12, 22, 10, 0, tzinfo=timezone.utc)

    # Simulate orphan checkpoint created with scheduled_run_id before DB workflow_id or agent_plan_id committed
    wf = exec1.create_workflow(
        goal="extract page pricing",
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
        agent_plan_id="plan_orphan_1",
        scheduled_run_id="srun_orphan_1",
    )
    assert wf.scheduled_run_id == "srun_orphan_1"

    async with maker() as s:
        sched = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Orphan recovery",
            goal="extract page pricing",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="10:00",
            timezone="UTC",
            active_run_id="srun_orphan_1",
        )
        s.add(sched)
        await s.flush()
        s.add(
            ScheduledTaskRunModel(
                id="srun_orphan_1",
                schedule_id=sched.id,
                owner_user_id="u-alice",
                idempotency_key=f"{sched.id}:1",
                scheduled_for_utc=now,
                status=ScheduledRunStatus.CLAIMED.value,
                agent_plan_id=None,
                workflow_id=None,
            )
        )
        await s.commit()

    # Cross-user lookup isolation
    assert exec1.get_workflow_by_scheduled_run("srun_orphan_1", "u-bob") is None
    assert exec1.get_workflow_by_scheduled_run("srun_orphan_1", "u-alice") is not None

    # Restart
    BrowserWorkflowExecutor.reset_instance()
    exec2 = BrowserWorkflowExecutor.get_instance(checkpoint_store=cp_store)

    calls = []

    async def fake_obs(name, arguments, approval_token=None, user_id=None, **kw):
        calls.append(name)
        return ToolExecutionResult(success=True, tool_name=name, output={"title": "OK", "untrusted_web_content": True})

    svc = ProactiveSchedulerService(session_factory=maker, now_fn=lambda: now)
    with patch.object(exec2.tools, "execute_tool", side_effect=fake_obs):
        rec1 = await svc.recover_interrupted_runs()
        assert rec1 == ["srun_orphan_1"]
        # Repeated recovery does not re-execute
        rec2 = await svc.recover_interrupted_runs()
        assert rec2 == []

    assert len(calls) == 1
    async with maker() as s:
        run_row = await s.get(ScheduledTaskRunModel, "srun_orphan_1")
        assert run_row.workflow_id == wf.workflow_id
        assert run_row.agent_plan_id == "plan_orphan_1"
        assert run_row.status == ScheduledRunStatus.COMPLETED.value

    await eng.dispose()


@pytest.mark.asyncio
async def test_3_concurrent_dispatch_creates_at_most_one_workflow(tmp_path: Path):
    eng, maker = await _make_db(tmp_path)
    cp_store = DurableCheckpointStore(storage_dir=tmp_path / "cp")
    shared_exec = BrowserWorkflowExecutor.get_instance(checkpoint_store=cp_store)
    now = datetime(2026, 12, 22, 10, 0, tzinfo=timezone.utc)

    async with maker() as s:
        sched = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Concurrent dispatch",
            goal="extract page pricing",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="10:00",
            timezone="UTC",
            active_run_id="srun_conc_1",
        )
        s.add(sched)
        await s.flush()
        s.add(
            ScheduledTaskRunModel(
                id="srun_conc_1",
                schedule_id=sched.id,
                owner_user_id="u-alice",
                idempotency_key=f"{sched.id}:1",
                scheduled_for_utc=now,
                status=ScheduledRunStatus.CLAIMED.value,
            )
        )
        await s.commit()

    async def fake_exec(name, arguments, approval_token=None, user_id=None, **kw):
        return ToolExecutionResult(success=True, tool_name=name, output={"title": "OK", "untrusted_web_content": True})

    svc_a = ProactiveSchedulerService(session_factory=maker, worker_id="d-a", now_fn=lambda: now)
    svc_b = ProactiveSchedulerService(session_factory=maker, worker_id="d-b", now_fn=lambda: now)

    with patch.object(shared_exec.tools, "execute_tool", side_effect=fake_exec):
        res_a, res_b = await asyncio.gather(svc_a.dispatch_run("srun_conc_1"), svc_b.dispatch_run("srun_conc_1"))

    # Exactly one dispatcher succeeded, the other returned None
    assert sorted([res_a is not None, res_b is not None]) == [False, True]
    assert len(list((tmp_path / "cp").glob("bwf_*.json"))) == 1

    await eng.dispose()


@pytest.mark.asyncio
async def test_7_and_8_and_9_pause_recovery_non_idempotent_safety_and_legacy_checkpoint(tmp_path: Path):
    eng, maker = await _make_db(tmp_path)
    cp_store = DurableCheckpointStore(storage_dir=tmp_path / "cp")
    exec1 = BrowserWorkflowExecutor.get_instance(checkpoint_store=cp_store)
    now = datetime(2026, 12, 22, 10, 0, tzinfo=timezone.utc)

    # Legacy checkpoint without scheduled_run_id
    cp_store.save_checkpoint(
        LongHorizonTaskCheckpoint(
            task_id="bwf_legacy_no_run",
            user_goal="legacy",
            durable_state=BrowserWorkflowState.AWAITING_AUTH.value,
            world_state_references={
                "owner_user_id": "u-alice",
                "current_step_index": 0,
                "auth_prompt": "Sign in required",
                "steps": [],
            },
        )
    )
    legacy_wf = exec1.load_workflow("bwf_legacy_no_run", "u-alice")
    assert legacy_wf is not None
    assert legacy_wf.scheduled_run_id is None

    # AWAITING_APPROVAL checkpoint preserved across restart
    wf_appr = exec1.create_workflow(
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
                status="blocked",
                approval_id="appr_saved_1",
            )
        ],
        scheduled_run_id="srun_appr_1",
    )
    wf_appr.state = BrowserWorkflowState.AWAITING_APPROVAL
    wf_appr.pending_approval_id = "appr_saved_1"
    exec1._save_checkpoint(wf_appr)

    async with maker() as s:
        sched = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Appr",
            goal="submit",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="10:00",
            timezone="UTC",
            active_run_id="srun_appr_1",
        )
        s.add(sched)
        await s.flush()
        s.add(
            ScheduledTaskRunModel(
                id="srun_appr_1",
                schedule_id=sched.id,
                owner_user_id="u-alice",
                idempotency_key=f"{sched.id}:1",
                scheduled_for_utc=now,
                status=ScheduledRunStatus.RUNNING.value,
                workflow_id=wf_appr.workflow_id,
            )
        )
        await s.commit()

    svc = ProactiveSchedulerService(session_factory=maker, now_fn=lambda: now)
    rec = await svc.recover_interrupted_runs()
    assert rec == ["srun_appr_1"]

    async with maker() as s:
        r = await s.get(ScheduledTaskRunModel, "srun_appr_1")
        assert r.status == ScheduledRunStatus.AWAITING_APPROVAL.value
        assert r.approval_id == "appr_saved_1"

    await eng.dispose()
