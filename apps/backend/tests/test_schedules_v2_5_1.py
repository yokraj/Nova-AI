"""Focused tests for Nova V2.5.1: Persistent Schedule Storage & Management."""

from datetime import datetime, timezone
from pathlib import Path
import sqlite3
from zoneinfo import ZoneInfo

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.ai.automation.recurrence import RecurrenceError, compute_next_run_utc, validate_timezone
from app.database.base import Base
from app.database.models.schedule_model import (
    ScheduleStatus,
    ScheduleType,
    ScheduledRunStatus,
    ScheduledTaskModel,
    ScheduledTaskRunModel,
)
from app.database.session import get_db
from app.identity.infrastructure.security import create_access_token
from app.main import app


def _make_auth_header(user_id: str) -> dict:
    tok = create_access_token(
        {
            "sub": user_id,
            "user_id": user_id,
            "role": "admin",
            "permissions": ["platform:read", "platform:write"],
        }
    )
    return {"Authorization": f"Bearer {tok}"}


def test_1_migration_0006_upgrade_and_downgrade(tmp_path: Path):
    db_file = tmp_path / "mig_test.db"
    backend_root = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend_root / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_root / "alembic"))

    # Create pre-0006 state using a temporary async engine URL override via alembic.command
    sync_url = f"sqlite:///{db_file.as_posix()}"
    async_url = f"sqlite+aiosqlite:///{db_file.as_posix()}"

    from app.database import session as db_session_mod

    orig_engine = db_session_mod.engine
    test_engine = create_async_engine(async_url)
    db_session_mod.engine = test_engine
    try:
        # Stamp 0005 after creating baseline tables? Better: run full upgrade to head, then downgrade -1, then upgrade head
        command.upgrade(cfg, "head")
        with sqlite3.connect(db_file) as conn:
            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            assert "scheduled_tasks" in tables
            assert "scheduled_task_runs" in tables

        command.downgrade(cfg, "0005_baseline_61_table_schema")
        with sqlite3.connect(db_file) as conn:
            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            assert "scheduled_tasks" not in tables
            assert "scheduled_task_runs" not in tables

        command.upgrade(cfg, "0006_create_scheduled_tasks_and_runs_tables")
        with sqlite3.connect(db_file) as conn:
            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            assert "scheduled_tasks" in tables
            assert "scheduled_task_runs" in tables
    finally:
        db_session_mod.engine = orig_engine


@pytest.mark.asyncio
async def test_2_model_persistence_and_idempotency_constraint(tmp_path: Path):
    db_url = f"sqlite+aiosqlite:///{(tmp_path / 'models.db').as_posix()}"
    eng = create_async_engine(db_url)
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    maker = async_sessionmaker(bind=eng, expire_on_commit=False)
    async with maker() as session:
        sched = ScheduledTaskModel(
            owner_user_id="u-alice",
            name="Morning check",
            goal="open https://example.com",
            schedule_type=ScheduleType.DAILY.value,
            schedule_expr="09:00",
            timezone="UTC",
            next_run_at_utc=datetime(2026, 12, 23, 9, 0, tzinfo=timezone.utc),
        )
        session.add(sched)
        await session.flush()

        run1 = ScheduledTaskRunModel(
            schedule_id=sched.id,
            owner_user_id="u-alice",
            idempotency_key=f"{sched.id}:2026-12-23T09:00:00Z",
            scheduled_for_utc=datetime(2026, 12, 23, 9, 0, tzinfo=timezone.utc),
            status=ScheduledRunStatus.PENDING.value,
        )
        session.add(run1)
        await session.commit()

        run_dup = ScheduledTaskRunModel(
            schedule_id=sched.id,
            owner_user_id="u-alice",
            idempotency_key=f"{sched.id}:2026-12-23T09:00:00Z",
            scheduled_for_utc=datetime(2026, 12, 23, 9, 0, tzinfo=timezone.utc),
            status=ScheduledRunStatus.PENDING.value,
        )
        session.add(run_dup)
        with pytest.raises(IntegrityError):
            await session.commit()
        await session.rollback()

    await eng.dispose()


def test_3_recurrence_calculations_and_invalid_inputs():
    ref = datetime(2026, 12, 22, 8, 0, tzinfo=timezone.utc)

    # DAILY
    nxt_daily = compute_next_run_utc("DAILY", "09:30", "UTC", after_utc=ref)
    assert nxt_daily == datetime(2026, 12, 22, 9, 30, tzinfo=timezone.utc)

    # WEEKLY (2026-12-22 is Tuesday; next WED is 2026-12-23)
    nxt_weekly = compute_next_run_utc("WEEKLY", "MON,WED@10:00", "UTC", after_utc=ref)
    assert nxt_weekly == datetime(2026, 12, 23, 10, 0, tzinfo=timezone.utc)

    # INTERVAL
    nxt_int = compute_next_run_utc("INTERVAL", "300", "UTC", after_utc=ref)
    assert nxt_int == datetime(2026, 12, 22, 8, 5, tzinfo=timezone.utc)

    # ONCE
    nxt_once = compute_next_run_utc("ONCE", "2026-12-25T12:00:00Z", "UTC", after_utc=ref)
    assert nxt_once == datetime(2026, 12, 25, 12, 0, tzinfo=timezone.utc)
    assert compute_next_run_utc("ONCE", "2026-12-20T12:00:00Z", "UTC", after_utc=ref) is None

    # CRON
    nxt_cron = compute_next_run_utc("CRON", "*/15 9 * * 1-5", "UTC", after_utc=ref)
    assert nxt_cron == datetime(2026, 12, 22, 9, 0, tzinfo=timezone.utc)

    # Invalid inputs
    with pytest.raises(RecurrenceError):
        validate_timezone("Mars/Olympus_Mons")
    with pytest.raises(RecurrenceError):
        compute_next_run_utc("DAILY", "25:99", "UTC", after_utc=ref)
    with pytest.raises(RecurrenceError):
        compute_next_run_utc("WEEKLY", "FUNDAY@09:00", "UTC", after_utc=ref)
    with pytest.raises(RecurrenceError):
        compute_next_run_utc("INTERVAL", "0", "UTC", after_utc=ref)
    with pytest.raises(RecurrenceError):
        compute_next_run_utc("CRON", "* * *", "UTC", after_utc=ref)


def test_4_dst_transitions_america_new_york():
    ny = ZoneInfo("America/New_York")

    # Spring forward: 2026-03-08 02:00 -> 03:00 (02:30 local does not exist)
    # DAILY 02:30 starting before 2026-03-08 skips the non-existent 02:30 and fires 2026-03-09 02:30 EDT (06:30 UTC)
    pre_spring = datetime(2026, 3, 8, 6, 0, tzinfo=timezone.utc)  # 01:00 EST
    nxt_spring = compute_next_run_utc("DAILY", "02:30", "America/New_York", after_utc=pre_spring)
    assert nxt_spring is not None
    assert nxt_spring.astimezone(ny).hour == 2
    assert nxt_spring.astimezone(ny).minute == 30
    assert nxt_spring.astimezone(ny).day == 9

    # Fall back: 2026-11-01 02:00 EDT -> 01:00 EST (01:30 occurs twice; fold=0 picks first occurrence)
    pre_fall = datetime(2026, 11, 1, 4, 0, tzinfo=timezone.utc)  # 00:00 EDT
    nxt_fall = compute_next_run_utc("DAILY", "01:30", "America/New_York", after_utc=pre_fall)
    assert nxt_fall == datetime(2026, 11, 1, 5, 30, tzinfo=timezone.utc)


def test_5_api_crud_isolation_lifecycle_and_active_run_guard(tmp_path: Path):
    import asyncio

    db_url = f"sqlite+aiosqlite:///{(tmp_path / 'api.db').as_posix()}"
    eng = create_async_engine(db_url)

    async def _init():
        async with eng.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

    asyncio.run(_init())
    maker = async_sessionmaker(bind=eng, expire_on_commit=False)

    async def _override_get_db():
        async with maker() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    app.dependency_overrides[get_db] = _override_get_db
    client = TestClient(app)
    alice_hdr = _make_auth_header("u-alice")
    bob_hdr = _make_auth_header("u-bob")

    try:
        # Unauthenticated rejected
        assert client.get("/api/v1/schedules").status_code == 401

        # Reject owner_user_id in request body (extra="forbid")
        r_extra = client.post(
            "/api/v1/schedules",
            headers=alice_hdr,
            json={
                "name": "Bad",
                "goal": "open https://example.com",
                "scheduleType": "DAILY",
                "scheduleExpr": "09:00",
                "owner_user_id": "u-bob",
            },
        )
        assert r_extra.status_code == 422

        # Invalid recurrence rejected
        r_bad = client.post(
            "/api/v1/schedules",
            headers=alice_hdr,
            json={
                "name": "Bad TZ",
                "goal": "open https://example.com",
                "scheduleType": "DAILY",
                "scheduleExpr": "09:00",
                "timezone": "Invalid/Zone",
            },
        )
        assert r_bad.status_code == 400

        # Create valid schedule
        r_create = client.post(
            "/api/v1/schedules",
            headers=alice_hdr,
            json={
                "name": "Daily Check",
                "goal": "navigate to https://example.com and extract status",
                "scheduleType": "DAILY",
                "scheduleExpr": "09:00",
                "timezone": "UTC",
            },
        )
        assert r_create.status_code == 201, r_create.text
        created = r_create.json()
        sid = created["id"]
        assert created["status"] == "ACTIVE"
        assert created["nextRunAtUtc"] is not None

        # Cross-user isolation
        assert client.get("/api/v1/schedules", headers=bob_hdr).json() == []
        assert client.get(f"/api/v1/schedules/{sid}", headers=bob_hdr).status_code == 403
        assert client.patch(f"/api/v1/schedules/{sid}", headers=bob_hdr, json={"name": "Hack"}).status_code == 403
        assert client.post(f"/api/v1/schedules/{sid}/pause", headers=bob_hdr).status_code == 403
        assert client.post(f"/api/v1/schedules/{sid}/resume", headers=bob_hdr).status_code == 403
        assert client.post(f"/api/v1/schedules/{sid}/cancel", headers=bob_hdr).status_code == 403
        assert client.get(f"/api/v1/schedules/{sid}/runs", headers=bob_hdr).status_code == 403

        # Update, Pause, Resume, Runs
        r_patch = client.patch(f"/api/v1/schedules/{sid}", headers=alice_hdr, json={"name": "Renamed Check", "scheduleExpr": "10:15"})
        assert r_patch.status_code == 200
        assert r_patch.json()["name"] == "Renamed Check"

        r_pause = client.post(f"/api/v1/schedules/{sid}/pause", headers=alice_hdr)
        assert r_pause.status_code == 200
        assert r_pause.json()["status"] == "PAUSED"

        r_resume = client.post(f"/api/v1/schedules/{sid}/resume", headers=alice_hdr)
        assert r_resume.status_code == 200
        assert r_resume.json()["status"] == "ACTIVE"

        assert client.get(f"/api/v1/schedules/{sid}/runs", headers=alice_hdr).json() == []

        # Active-run edit restriction
        async def _set_active_run():
            async with maker() as s:
                row = await s.get(ScheduledTaskModel, sid)
                row.active_run_id = "srun_active123"
                await s.commit()

        asyncio.run(_set_active_run())
        r_locked = client.patch(f"/api/v1/schedules/{sid}", headers=alice_hdr, json={"goal": "changed"})
        assert r_locked.status_code == 409

        # Cancel clears nextRunAtUtc and prevents pause/resume
        r_cancel = client.post(f"/api/v1/schedules/{sid}/cancel", headers=alice_hdr)
        assert r_cancel.status_code == 200
        assert r_cancel.json()["status"] == "CANCELLED"
        assert r_cancel.json()["nextRunAtUtc"] is None
        assert client.post(f"/api/v1/schedules/{sid}/resume", headers=alice_hdr).status_code == 409
    finally:
        app.dependency_overrides.pop(get_db, None)
        asyncio.run(eng.dispose())
