"""Authenticated FastAPI REST router for Persistent Schedule Management (V2.5.1)."""

from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.automation.recurrence import RecurrenceError, compute_next_run_utc
from app.ai.automation.schedule_notifications import publish_schedule_event
from app.database.models.schedule_model import (
    MissedRunPolicy,
    OverlapPolicy,
    ScheduleStatus,
    ScheduleType,
    ScheduledRunStatus,
    ScheduledTaskModel,
    ScheduledTaskRunModel,
)
from app.database.session import get_db
from app.identity.infrastructure.rbac import PermissionChecker

router = APIRouter(prefix="/schedules", tags=["schedules"])
require_platform_read = PermissionChecker("platform:read")
require_platform_write = PermissionChecker("platform:write")


class CreateScheduleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(..., min_length=1, max_length=255)
    goal: str = Field(..., min_length=1, max_length=2000)
    scheduleType: ScheduleType
    scheduleExpr: Optional[str] = Field(default=None, max_length=128)
    timezone: str = Field(default="UTC", min_length=1, max_length=64)
    missedRunPolicy: MissedRunPolicy = MissedRunPolicy.SKIP
    overlapPolicy: OverlapPolicy = OverlapPolicy.SKIP_IF_RUNNING
    maxRetries: int = Field(default=0, ge=0, le=10)


class UpdateScheduleRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Optional[str] = Field(default=None, min_length=1, max_length=255)
    goal: Optional[str] = Field(default=None, min_length=1, max_length=2000)
    scheduleType: Optional[ScheduleType] = None
    scheduleExpr: Optional[str] = Field(default=None, max_length=128)
    timezone: Optional[str] = Field(default=None, min_length=1, max_length=64)
    missedRunPolicy: Optional[MissedRunPolicy] = None
    overlapPolicy: Optional[OverlapPolicy] = None
    maxRetries: Optional[int] = Field(default=None, ge=0, le=10)


def _require_user_id(claims: dict) -> str:
    user_id = str(claims.get("user_id") or "").strip()
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authenticated user_id required.",
        )
    return user_id


def _iso(dt: Optional[datetime]) -> Optional[str]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat()


def _serialize_schedule(s: ScheduledTaskModel) -> Dict[str, Any]:
    return {
        "id": s.id,
        "name": s.name,
        "goal": s.goal,
        "scheduleType": s.schedule_type,
        "scheduleExpr": s.schedule_expr,
        "timezone": s.timezone,
        "status": s.status,
        "missedRunPolicy": s.missed_run_policy,
        "overlapPolicy": s.overlap_policy,
        "maxRetries": s.max_retries,
        "nextRunAtUtc": _iso(s.next_run_at_utc),
        "lastRunAtUtc": _iso(s.last_run_at_utc),
        "activeRunId": s.active_run_id,
        "createdAt": _iso(s.created_at),
        "updatedAt": _iso(s.updated_at),
    }


def _serialize_run(r: ScheduledTaskRunModel) -> Dict[str, Any]:
    return {
        "id": r.id,
        "scheduleId": r.schedule_id,
        "idempotencyKey": r.idempotency_key,
        "scheduledForUtc": _iso(r.scheduled_for_utc),
        "status": r.status,
        "claimedBy": r.claimed_by,
        "claimedAtUtc": _iso(r.claimed_at_utc),
        "agentPlanId": r.agent_plan_id,
        "workflowId": r.workflow_id,
        "approvalId": r.approval_id,
        "attempt": r.attempt,
        "errorSummary": r.error_summary,
        "startedAtUtc": _iso(r.started_at_utc),
        "finishedAtUtc": _iso(r.finished_at_utc),
        "createdAt": _iso(r.created_at),
    }


async def _get_owned_schedule(
    schedule_id: str,
    user_id: str,
    db: AsyncSession,
) -> ScheduledTaskModel:
    stmt = select(ScheduledTaskModel).where(ScheduledTaskModel.id == schedule_id)
    result = await db.execute(stmt)
    schedule = result.scalar_one_or_none()
    if schedule is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Schedule '{schedule_id}' not found.",
        )
    if schedule.owner_user_id != user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied: schedule belongs to another user.",
        )
    return schedule


@router.post("", response_model=dict, status_code=status.HTTP_201_CREATED)
async def create_schedule(
    payload: CreateScheduleRequest,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(require_platform_write),
):
    user_id = _require_user_id(claims)
    try:
        next_run = compute_next_run_utc(
            payload.scheduleType.value,
            payload.scheduleExpr,
            payload.timezone,
        )
    except RecurrenceError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    if payload.scheduleType == ScheduleType.ONCE and next_run is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="ONCE schedule datetime must be in the future.",
        )

    schedule = ScheduledTaskModel(
        owner_user_id=user_id,
        name=payload.name.strip(),
        goal=payload.goal.strip(),
        schedule_type=payload.scheduleType.value,
        schedule_expr=payload.scheduleExpr.strip() if payload.scheduleExpr else None,
        timezone=payload.timezone.strip(),
        status=ScheduleStatus.ACTIVE.value,
        missed_run_policy=payload.missedRunPolicy.value,
        overlap_policy=payload.overlapPolicy.value,
        max_retries=payload.maxRetries,
        next_run_at_utc=next_run,
    )
    db.add(schedule)
    await db.flush()
    await db.refresh(schedule)
    await publish_schedule_event(
        user_id,
        "schedule.created",
        schedule_id=schedule.id,
        status=schedule.status,
        message=f"Schedule '{schedule.name}' created.",
    )
    return _serialize_schedule(schedule)


@router.get("", response_model=List[dict])
async def list_schedules(
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(require_platform_read),
):
    user_id = _require_user_id(claims)
    stmt = (
        select(ScheduledTaskModel)
        .where(ScheduledTaskModel.owner_user_id == user_id)
        .order_by(ScheduledTaskModel.created_at.desc())
    )
    result = await db.execute(stmt)
    return [_serialize_schedule(s) for s in result.scalars().all()]


@router.get("/{schedule_id}", response_model=dict)
async def get_schedule(
    schedule_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(require_platform_read),
):
    user_id = _require_user_id(claims)
    schedule = await _get_owned_schedule(schedule_id, user_id, db)
    return _serialize_schedule(schedule)


@router.patch("/{schedule_id}", response_model=dict)
async def update_schedule(
    schedule_id: str,
    payload: UpdateScheduleRequest,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(require_platform_write),
):
    user_id = _require_user_id(claims)
    schedule = await _get_owned_schedule(schedule_id, user_id, db)

    if schedule.status in (ScheduleStatus.COMPLETED.value, ScheduleStatus.CANCELLED.value):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot edit schedule in terminal state '{schedule.status}'.",
        )
    if schedule.active_run_id is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot edit schedule while a scheduled run is active.",
        )

    new_type = payload.scheduleType.value if payload.scheduleType is not None else schedule.schedule_type
    new_expr = payload.scheduleExpr.strip() if payload.scheduleExpr is not None else schedule.schedule_expr
    new_tz = payload.timezone.strip() if payload.timezone is not None else schedule.timezone

    if any(v is not None for v in (payload.scheduleType, payload.scheduleExpr, payload.timezone)):
        try:
            next_run = compute_next_run_utc(new_type, new_expr, new_tz)
        except RecurrenceError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        if new_type == ScheduleType.ONCE.value and next_run is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="ONCE schedule datetime must be in the future.",
            )
        schedule.schedule_type = new_type
        schedule.schedule_expr = new_expr
        schedule.timezone = new_tz
        if schedule.status == ScheduleStatus.ACTIVE.value:
            schedule.next_run_at_utc = next_run

    if payload.name is not None:
        schedule.name = payload.name.strip()
    if payload.goal is not None:
        schedule.goal = payload.goal.strip()
    if payload.missedRunPolicy is not None:
        schedule.missed_run_policy = payload.missedRunPolicy.value
    if payload.overlapPolicy is not None:
        schedule.overlap_policy = payload.overlapPolicy.value
    if payload.maxRetries is not None:
        schedule.max_retries = payload.maxRetries

    await db.flush()
    await db.refresh(schedule)
    await publish_schedule_event(
        user_id,
        "schedule.updated",
        schedule_id=schedule.id,
        status=schedule.status,
        message=f"Schedule '{schedule.name}' updated.",
    )
    return _serialize_schedule(schedule)


@router.post("/{schedule_id}/pause", response_model=dict)
async def pause_schedule(
    schedule_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(require_platform_write),
):
    user_id = _require_user_id(claims)
    schedule = await _get_owned_schedule(schedule_id, user_id, db)
    if schedule.status in (ScheduleStatus.COMPLETED.value, ScheduleStatus.CANCELLED.value):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot pause schedule in terminal state '{schedule.status}'.",
        )
    schedule.status = ScheduleStatus.PAUSED.value
    await db.flush()
    await db.refresh(schedule)
    await publish_schedule_event(
        user_id,
        "schedule.paused",
        schedule_id=schedule.id,
        status=schedule.status,
        message=f"Schedule '{schedule.name}' paused.",
    )
    return _serialize_schedule(schedule)


@router.post("/{schedule_id}/resume", response_model=dict)
async def resume_schedule(
    schedule_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(require_platform_write),
):
    user_id = _require_user_id(claims)
    schedule = await _get_owned_schedule(schedule_id, user_id, db)
    if schedule.status in (ScheduleStatus.COMPLETED.value, ScheduleStatus.CANCELLED.value):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot resume schedule in terminal state '{schedule.status}'.",
        )
    try:
        next_run = compute_next_run_utc(
            schedule.schedule_type,
            schedule.schedule_expr,
            schedule.timezone,
        )
    except RecurrenceError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    if schedule.schedule_type == ScheduleType.ONCE.value and next_run is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot resume expired ONCE schedule.",
        )

    schedule.status = ScheduleStatus.ACTIVE.value
    schedule.next_run_at_utc = next_run
    await db.flush()
    await db.refresh(schedule)
    await publish_schedule_event(
        user_id,
        "schedule.resumed",
        schedule_id=schedule.id,
        status=schedule.status,
        message=f"Schedule '{schedule.name}' resumed.",
    )
    return _serialize_schedule(schedule)


@router.post("/{schedule_id}/cancel", response_model=dict)
async def cancel_schedule(
    schedule_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(require_platform_write),
):
    user_id = _require_user_id(claims)
    schedule = await _get_owned_schedule(schedule_id, user_id, db)

    if schedule.active_run_id:
        run = await db.get(ScheduledTaskRunModel, schedule.active_run_id)
        if run is not None and run.owner_user_id == user_id:
            target_id = run.workflow_id or run.agent_plan_id
            if target_id:
                from app.intelligence.agent_execution_engine import AgentExecutionEngine

                try:
                    AgentExecutionEngine().cancel_browser_task(target_id, user_id=user_id)
                except KeyError:
                    pass
            run.status = ScheduledRunStatus.CANCELLED.value
            run.error_summary = "Cancelled via schedule cancellation."
            run.finished_at_utc = datetime.now(timezone.utc)
        schedule.active_run_id = None

    schedule.status = ScheduleStatus.CANCELLED.value
    schedule.next_run_at_utc = None
    await db.flush()
    await db.refresh(schedule)
    await publish_schedule_event(
        user_id,
        "schedule.cancelled",
        schedule_id=schedule.id,
        status=schedule.status,
        message=f"Schedule '{schedule.name}' cancelled.",
    )
    return _serialize_schedule(schedule)


@router.get("/{schedule_id}/runs", response_model=List[dict])
async def list_schedule_runs(
    schedule_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(require_platform_read),
):
    user_id = _require_user_id(claims)
    await _get_owned_schedule(schedule_id, user_id, db)
    stmt = (
        select(ScheduledTaskRunModel)
        .where(
            ScheduledTaskRunModel.schedule_id == schedule_id,
            ScheduledTaskRunModel.owner_user_id == user_id,
        )
        .order_by(ScheduledTaskRunModel.created_at.desc())
    )
    result = await db.execute(stmt)
    return [_serialize_run(r) for r in result.scalars().all()]


class ResumeScheduledRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    approvalToken: Optional[str] = None


@router.post("/{schedule_id}/runs/{run_id}/resume", response_model=dict)
async def resume_schedule_run(
    schedule_id: str,
    run_id: str,
    payload: Optional[ResumeScheduledRunRequest] = None,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(require_platform_write),
):
    user_id = _require_user_id(claims)
    await _get_owned_schedule(schedule_id, user_id, db)

    from app.ai.automation.proactive_scheduler import ProactiveSchedulerService

    scheduler = ProactiveSchedulerService.get_instance()
    try:
        updated = await scheduler.resume_scheduled_run(
            run_id,
            user_id=user_id,
            approval_token=payload.approvalToken if payload else None,
        )
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    await publish_schedule_event(
        user_id,
        "schedule.workflow_resumed",
        schedule_id=schedule_id,
        run_id=updated.id,
        workflow_id=updated.workflow_id,
        agent_plan_id=updated.agent_plan_id,
        approval_id=updated.approval_id,
        status=updated.status,
        message=f"Scheduled run '{updated.id}' resumed ({updated.status}).",
    )
    return _serialize_run(updated)


@router.post("/{schedule_id}/runs/{run_id}/cancel", response_model=dict)
async def cancel_schedule_run(
    schedule_id: str,
    run_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(require_platform_write),
):
    user_id = _require_user_id(claims)
    await _get_owned_schedule(schedule_id, user_id, db)

    from app.ai.automation.proactive_scheduler import ProactiveSchedulerService

    scheduler = ProactiveSchedulerService.get_instance()
    try:
        updated = await scheduler.cancel_scheduled_run(run_id, user_id=user_id)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    await publish_schedule_event(
        user_id,
        "schedule.run_cancelled",
        schedule_id=schedule_id,
        run_id=updated.id,
        workflow_id=updated.workflow_id,
        agent_plan_id=updated.agent_plan_id,
        status=updated.status,
        message=f"Scheduled run '{updated.id}' cancelled.",
    )
    return _serialize_run(updated)
