"""Focused tests for Nova V2.5.2: Durable ProactiveSchedulerService."""

import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.ai.automation.proactive_scheduler import ProactiveSchedulerService
from app.database.base import Base
from app.database.models.schedule_model import (
    MissedRunPolicy,
    OverlapPolicy,
    ScheduleStatus,
    ScheduleType,
    ScheduledRunStatus,
    ScheduledTaskModel,
    ScheduledTaskRunModel,
)


async def _make_session_factory(tmp_path: Path, name: str = "sched.db"):
    eng = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / name).as_posix()}")
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    return eng, async_sessionmaker(bind=eng, expire_on_commit=False)


@pytest.mark.asyncio
async def test_1_due_discovery_advancement_and_terminal_once(tmp_path: Path):
    eng, maker = await _make_session_factory(tmp_path)
    now = datetime(2026, 12, 22, 10, 0, tzinfo=timezone.utc)

    async with maker() as s:
        s_once = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="One-time",
            goal="open https://example.com",
            schedule_type=ScheduleType.ONCE.value,
            schedule_expr="2026-12-22T09:59:30Z",
            timezone="UTC",
            next_run_at_utc=datetime(2026, 12, 22, 9, 59, 30, tzinfo=timezone.utc),
        )
        s_daily = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Daily",
            goal="open https://example.com",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="09:59",
            timezone="UTC",
            next_run_at_utc=datetime(2026, 12, 22, 9, 59, 30, tzinfo=timezone.utc),
        )
        s.add_all([s_once, s_daily])
        await s.commit()
        once_id, daily_id = s_once.id, s_daily.id

    svc = ProactiveSchedulerService(session_factory=maker, now_fn=lambda: now)
    res = await svc.poll_and_claim_once()
    assert len(res["created"]) == 2
    assert len(res["claimed"]) == 2

    async with maker() as s:
        once_row = await s.get(ScheduledTaskModel, once_id)
        daily_row = await s.get(ScheduledTaskModel, daily_id)
        assert once_row.status == ScheduleStatus.COMPLETED.value
        assert once_row.next_run_at_utc is None
        assert daily_row.status == ScheduleStatus.ACTIVE.value
        assert daily_row.next_run_at_utc.replace(tzinfo=timezone.utc) == datetime(
            2026, 12, 23, 9, 59, tzinfo=timezone.utc
        )

    await eng.dispose()


@pytest.mark.asyncio
async def test_2_and_3_concurrent_pollers_atomic_claim_and_restart_idempotency(tmp_path: Path):
    eng, maker = await _make_session_factory(tmp_path)
    now = datetime(2026, 12, 22, 10, 0, tzinfo=timezone.utc)

    async with maker() as s:
        sched = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Concurrent test",
            goal="open https://example.com",
            schedule_type=ScheduleType.INTERVAL.value,
            schedule_expr="3600",
            timezone="UTC",
            next_run_at_utc=now - timedelta(seconds=5),
        )
        s.add(sched)
        await s.commit()
        sched_id = sched.id

    svc_a = ProactiveSchedulerService(session_factory=maker, worker_id="worker-a", now_fn=lambda: now)
    svc_b = ProactiveSchedulerService(session_factory=maker, worker_id="worker-b", now_fn=lambda: now)

    res_a, res_b = await asyncio.gather(svc_a.poll_and_claim_once(), svc_b.poll_and_claim_once())
    total_created = len(res_a["created"]) + len(res_b["created"])
    total_claimed = len(res_a["claimed"]) + len(res_b["claimed"])
    assert total_created == 1
    assert total_claimed == 1

    # Simulated restart + repeated poll at same timestamp does not create another run
    svc_c = ProactiveSchedulerService(session_factory=maker, worker_id="worker-c", now_fn=lambda: now)
    res_c = await svc_c.poll_and_claim_once()
    assert res_c == {"created": [], "claimed": []}

    async with maker() as s:
        runs = (
            await s.execute(select(ScheduledTaskRunModel).where(ScheduledTaskRunModel.schedule_id == sched_id))
        ).scalars().all()
        assert len(runs) == 1
        assert runs[0].status == ScheduledRunStatus.CLAIMED.value
        assert runs[0].attempt == 1

    await eng.dispose()


@pytest.mark.asyncio
async def test_4_missed_run_policies(tmp_path: Path):
    eng, maker = await _make_session_factory(tmp_path)
    now = datetime(2026, 12, 22, 12, 0, tzinfo=timezone.utc)
    missed_at = now - timedelta(hours=2)

    async with maker() as s:
        s_skip = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Skip",
            goal="g",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="10:00",
            timezone="UTC",
            missed_run_policy=MissedRunPolicy.SKIP.value,
            next_run_at_utc=missed_at,
        )
        s_catchup = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Catchup",
            goal="g",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="10:00",
            timezone="UTC",
            missed_run_policy=MissedRunPolicy.RUN_ONCE_CATCHUP.value,
            next_run_at_utc=missed_at,
        )
        s_fail = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Fail",
            goal="g",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="10:00",
            timezone="UTC",
            missed_run_policy=MissedRunPolicy.FAIL.value,
            next_run_at_utc=missed_at,
        )
        s.add_all([s_skip, s_catchup, s_fail])
        await s.commit()
        ids = (s_skip.id, s_catchup.id, s_fail.id)

    svc = ProactiveSchedulerService(session_factory=maker, missed_grace_seconds=60.0, now_fn=lambda: now)
    await svc.poll_and_claim_once()

    async with maker() as s:
        r_skip = (await s.execute(select(ScheduledTaskRunModel).where(ScheduledTaskRunModel.schedule_id == ids[0]))).scalar_one()
        r_catch = (await s.execute(select(ScheduledTaskRunModel).where(ScheduledTaskRunModel.schedule_id == ids[1]))).scalar_one()
        r_fail = (await s.execute(select(ScheduledTaskRunModel).where(ScheduledTaskRunModel.schedule_id == ids[2]))).scalar_one()

        assert r_skip.status == ScheduledRunStatus.SKIPPED.value
        assert r_catch.status == ScheduledRunStatus.CLAIMED.value
        assert r_fail.status == ScheduledRunStatus.FAILED.value

    await eng.dispose()


@pytest.mark.asyncio
async def test_5_overlap_policies(tmp_path: Path):
    eng, maker = await _make_session_factory(tmp_path)
    now = datetime(2026, 12, 22, 10, 0, tzinfo=timezone.utc)

    async with maker() as s:
        s_skip = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Overlap Skip",
            goal="g",
            schedule_type=ScheduleType.INTERVAL.value,
            schedule_expr="60",
            timezone="UTC",
            overlap_policy=OverlapPolicy.SKIP_IF_RUNNING.value,
            next_run_at_utc=now - timedelta(seconds=1),
            active_run_id="srun_existing_1",
        )
        s_queue = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Overlap Queue",
            goal="g",
            schedule_type=ScheduleType.INTERVAL.value,
            schedule_expr="60",
            timezone="UTC",
            overlap_policy=OverlapPolicy.QUEUE.value,
            next_run_at_utc=now - timedelta(seconds=1),
            active_run_id="srun_existing_2",
        )
        s_allow = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Overlap Allow",
            goal="g",
            schedule_type=ScheduleType.INTERVAL.value,
            schedule_expr="60",
            timezone="UTC",
            overlap_policy=OverlapPolicy.ALLOW.value,
            next_run_at_utc=now - timedelta(seconds=1),
            active_run_id="srun_existing_3",
        )
        s.add_all([s_skip, s_queue, s_allow])
        await s.commit()
        ids = (s_skip.id, s_queue.id, s_allow.id)

    svc = ProactiveSchedulerService(session_factory=maker, now_fn=lambda: now)
    await svc.poll_and_claim_once()

    async with maker() as s:
        r_skip = (await s.execute(select(ScheduledTaskRunModel).where(ScheduledTaskRunModel.schedule_id == ids[0]))).scalar_one()
        r_queue = (await s.execute(select(ScheduledTaskRunModel).where(ScheduledTaskRunModel.schedule_id == ids[1]))).scalar_one()
        r_allow = (await s.execute(select(ScheduledTaskRunModel).where(ScheduledTaskRunModel.schedule_id == ids[2]))).scalar_one()

        assert r_skip.status == ScheduledRunStatus.SKIPPED.value
        assert r_queue.status == ScheduledRunStatus.PENDING.value
        assert r_allow.status == ScheduledRunStatus.CLAIMED.value

    await eng.dispose()


@pytest.mark.asyncio
async def test_6_stale_claim_recovery_does_not_blindly_retry(tmp_path: Path):
    eng, maker = await _make_session_factory(tmp_path)
    now = datetime(2026, 12, 22, 12, 0, tzinfo=timezone.utc)

    async with maker() as s:
        sched = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Stale",
            goal="g",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="09:00",
            timezone="UTC",
            active_run_id="srun_stale_1",
            next_run_at_utc=now + timedelta(hours=20),
        )
        s.add(sched)
        await s.flush()
        stale_run = ScheduledTaskRunModel(
            id="srun_stale_1",
            schedule_id=sched.id,
            owner_user_id="u-alice",
            idempotency_key=f"{sched.id}:stale",
            scheduled_for_utc=now - timedelta(minutes=20),
            status=ScheduledRunStatus.CLAIMED.value,
            claimed_by="dead-worker",
            claimed_at_utc=now - timedelta(minutes=15),
            attempt=1,
        )
        s.add(stale_run)
        await s.commit()
        sched_id = sched.id

    svc = ProactiveSchedulerService(
        session_factory=maker,
        stale_claim_timeout_seconds=300.0,
        now_fn=lambda: now,
    )
    recovered = await svc.recover_stale_claims()
    assert recovered == ["srun_stale_1"]

    async with maker() as s:
        run_row = await s.get(ScheduledTaskRunModel, "srun_stale_1")
        sched_row = await s.get(ScheduledTaskModel, sched_id)
        assert run_row.status == ScheduledRunStatus.FAILED.value
        assert "unknown" in (run_row.error_summary or "").lower()
        assert run_row.attempt == 1
        assert sched_row.active_run_id is None

    await eng.dispose()


@pytest.mark.asyncio
async def test_7_and_8_pause_cancel_terminal_and_dst_advancement(tmp_path: Path):
    eng, maker = await _make_session_factory(tmp_path)
    ny = ZoneInfo("America/New_York")
    # 2026-03-08 01:30 EST (06:30 UTC) — just before 02:00 spring-forward
    now = datetime(2026, 3, 8, 6, 30, tzinfo=timezone.utc)

    async with maker() as s:
        s_paused = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Paused",
            goal="g",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="01:30",
            timezone="UTC",
            status=ScheduleStatus.PAUSED.value,
            next_run_at_utc=now - timedelta(seconds=5),
        )
        s_cancelled = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Cancelled",
            goal="g",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="01:30",
            timezone="UTC",
            status=ScheduleStatus.CANCELLED.value,
            next_run_at_utc=now - timedelta(seconds=5),
        )
        s_dst = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="DST",
            goal="g",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="02:30",
            timezone="America/New_York",
            next_run_at_utc=now - timedelta(seconds=5),
        )
        s.add_all([s_paused, s_cancelled, s_dst])
        await s.commit()
        dst_id = s_dst.id

    svc = ProactiveSchedulerService(session_factory=maker, now_fn=lambda: now)
    res = await svc.poll_and_claim_once()
    assert len(res["created"]) == 1

    async with maker() as s:
        dst_row = await s.get(ScheduledTaskModel, dst_id)
        nxt_local = dst_row.next_run_at_utc.replace(tzinfo=timezone.utc).astimezone(ny)
        assert nxt_local.day == 9
        assert nxt_local.hour == 2
        assert nxt_local.minute == 30

    await eng.dispose()


@pytest.mark.asyncio
async def test_9_graceful_idempotent_startup_and_shutdown(tmp_path: Path):
    eng, maker = await _make_session_factory(tmp_path)
    svc = ProactiveSchedulerService(session_factory=maker, poll_interval_seconds=60.0)

    await svc.start()
    first_task = svc._task
    assert svc.is_running is True

    # Duplicate start() is idempotent
    await svc.start()
    assert svc._task is first_task

    await svc.stop()
    assert svc.is_running is False
    assert svc._task is None

    await eng.dispose()
