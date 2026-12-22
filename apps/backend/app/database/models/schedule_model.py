"""SQLAlchemy ORM models for persistent proactive scheduled tasks and runs (V2.5)."""

from datetime import datetime, timezone
from enum import Enum
from typing import Optional
import uuid

from sqlalchemy import DateTime, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database.base import Base


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


class ScheduleType(str, Enum):
    ONCE = "ONCE"
    DAILY = "DAILY"
    WEEKLY = "WEEKLY"
    INTERVAL = "INTERVAL"
    CRON = "CRON"


class ScheduleStatus(str, Enum):
    ACTIVE = "ACTIVE"
    PAUSED = "PAUSED"
    COMPLETED = "COMPLETED"
    CANCELLED = "CANCELLED"


class MissedRunPolicy(str, Enum):
    SKIP = "SKIP"
    RUN_ONCE_CATCHUP = "RUN_ONCE_CATCHUP"
    FAIL = "FAIL"


class OverlapPolicy(str, Enum):
    SKIP_IF_RUNNING = "SKIP_IF_RUNNING"
    QUEUE = "QUEUE"
    ALLOW = "ALLOW"


class ScheduledRunStatus(str, Enum):
    PENDING = "PENDING"
    CLAIMED = "CLAIMED"
    RUNNING = "RUNNING"
    AWAITING_APPROVAL = "AWAITING_APPROVAL"
    AWAITING_AUTH = "AWAITING_AUTH"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"
    CANCELLED = "CANCELLED"
    SKIPPED = "SKIPPED"


class ScheduledTaskModel(Base):
    """Persistent user-owned schedule definition."""

    __tablename__ = "scheduled_tasks"

    id: Mapped[str] = mapped_column(
        String(36),
        primary_key=True,
        default=lambda: f"sched_{uuid.uuid4().hex[:12]}",
    )
    owner_user_id: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    goal: Mapped[str] = mapped_column(Text, nullable=False)
    schedule_type: Mapped[str] = mapped_column(String(20), nullable=False)
    schedule_expr: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    timezone: Mapped[str] = mapped_column(String(64), nullable=False, default="UTC")
    status: Mapped[str] = mapped_column(
        String(24), nullable=False, default=ScheduleStatus.ACTIVE.value, index=True
    )
    missed_run_policy: Mapped[str] = mapped_column(
        String(24), nullable=False, default=MissedRunPolicy.SKIP.value
    )
    overlap_policy: Mapped[str] = mapped_column(
        String(24), nullable=False, default=OverlapPolicy.SKIP_IF_RUNNING.value
    )
    max_retries: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    next_run_at_utc: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    last_run_at_utc: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    active_run_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utc_now, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utc_now, onupdate=_utc_now, nullable=False
    )

    runs = relationship(
        "ScheduledTaskRunModel",
        back_populates="schedule",
        cascade="all, delete-orphan",
        lazy="selectin",
    )

    __table_args__ = (
        Index("ix_scheduled_tasks_owner_status", "owner_user_id", "status"),
        Index("ix_scheduled_tasks_due", "status", "next_run_at_utc"),
    )


class ScheduledTaskRunModel(Base):
    """Durable execution and claim record for a scheduled task invocation."""

    __tablename__ = "scheduled_task_runs"

    id: Mapped[str] = mapped_column(
        String(36),
        primary_key=True,
        default=lambda: f"srun_{uuid.uuid4().hex[:12]}",
    )
    schedule_id: Mapped[str] = mapped_column(
        String(36),
        ForeignKey("scheduled_tasks.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    owner_user_id: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False, unique=True)
    scheduled_for_utc: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    status: Mapped[str] = mapped_column(
        String(24), nullable=False, default=ScheduledRunStatus.PENDING.value, index=True
    )
    claimed_by: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    claimed_at_utc: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    agent_plan_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    workflow_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, index=True)
    approval_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    attempt: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    error_summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    started_at_utc: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    finished_at_utc: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utc_now, nullable=False
    )

    schedule = relationship("ScheduledTaskModel", back_populates="runs")

    __table_args__ = (
        Index("ix_scheduled_task_runs_schedule_created", "schedule_id", "created_at"),
    )
