"""FastAPI REST router for Mission, Task, Checkpoint, Approval & Recovery Management.
"""

from typing import List, Optional, Any
import uuid
from fastapi import APIRouter, Depends, HTTPException, status, Query
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select

from app.database.session import get_db
from app.database.models.mission_model import MissionModel, MissionTaskModel
from app.database.models.mission_checkpoint_model import (
    MissionCheckpointModel,
    MissionApprovalModel,
    MissionRecoveryEventModel,
)
from app.identity.infrastructure.rbac import PermissionChecker, ROLE_PERMISSIONS
from app.security.approval_manager import approval_manager

router = APIRouter(prefix="/missions", tags=["missions"])


def _is_platform_admin(claims: dict) -> bool:
    role = str(claims.get("role") or "")
    return role == "admin" or "platform:admin" in ROLE_PERMISSIONS.get(role, set())


def _assert_mission_owner_or_admin(mission: MissionModel, claims: dict) -> str:
    meta = mission.metadata_json if isinstance(mission.metadata_json, dict) else {}
    owner_user_id = str(meta.get("owner_user_id") or "")
    caller_user_id = str(claims.get("user_id") or "")
    is_admin = _is_platform_admin(claims)
    if owner_user_id:
        if not is_admin and (not caller_user_id or caller_user_id != owner_user_id):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Access denied: mission belongs to another user.",
            )
        return owner_user_id
    if not is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied: mission ownership is unassigned; admin privilege required.",
        )
    return caller_user_id


class TaskCreateSchema(BaseModel):
    taskOrder: int = 1
    title: str
    description: str
    status: str = "PENDING"
    assignedAgent: Optional[str] = None
    dependencies: List[str] = Field(default_factory=list)


class MissionCreateSchema(BaseModel):
    title: str
    goal: str
    category: str = "automation"
    status: str = "PENDING"
    assignedAgent: Optional[str] = None
    tasks: List[TaskCreateSchema] = Field(default_factory=list)


class CheckpointCreateSchema(BaseModel):
    executionId: str
    checkpointId: str
    status: str = "EXECUTING"
    currentStep: int = 0
    completedSteps: List[Any] = Field(default_factory=list)
    pendingSteps: List[Any] = Field(default_factory=list)
    retryCounters: dict = Field(default_factory=dict)
    budgetState: dict = Field(default_factory=dict)
    approvalState: dict = Field(default_factory=dict)
    verificationResults: List[Any] = Field(default_factory=list)
    checkpointVersion: int = 1
    isSafeResumable: bool = True


class ApprovalActionSchema(BaseModel):
    decision: str = Field(..., pattern="^(APPROVE|REJECT)$")
    approvalId: str = Field(..., min_length=1, max_length=128)
    reason: Optional[str] = None


class ResumeMissionSchema(BaseModel):
    approvalToken: Optional[str] = None
    arguments: Optional[dict] = None


def format_mission(mission: MissionModel) -> dict:
    return {
        "id": str(mission.id),
        "title": mission.title,
        "goal": mission.goal,
        "category": mission.category,
        "status": mission.status,
        "progressPercent": mission.progress_percent,
        "assignedAgent": mission.assigned_agent,
        "createdAt": mission.created_at.isoformat() if mission.created_at else "",
        "updatedAt": mission.updated_at.isoformat() if mission.updated_at else "",
        "tasks": [
            {
                "id": str(t.id),
                "taskOrder": t.task_order,
                "title": t.title,
                "description": t.description,
                "status": t.status,
                "assignedAgent": t.assigned_agent,
                "dependencies": t.dependencies_json or [],
                "outputSummary": t.output_summary,
            }
            for t in (mission.tasks or [])
        ],
    }


def format_checkpoint(cp: MissionCheckpointModel) -> dict:
    return {
        "id": str(cp.id),
        "missionId": str(cp.mission_id),
        "executionId": cp.execution_id,
        "checkpointId": cp.checkpoint_id,
        "status": cp.status,
        "currentStep": cp.current_step,
        "completedSteps": cp.completed_steps_json,
        "pendingSteps": cp.pending_steps_json,
        "retryCounters": cp.retry_counters_json,
        "budgetState": cp.budget_state_json,
        "approvalState": cp.approval_state_json,
        "verificationResults": cp.verification_results_json,
        "checkpointVersion": cp.checkpoint_version,
        "isSafeResumable": cp.is_safe_resumable,
        "createdAt": cp.created_at.isoformat() if cp.created_at else "",
    }


@router.post("", response_model=dict, status_code=status.HTTP_201_CREATED)
async def create_mission(
    payload: MissionCreateSchema,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("platform:write")),
):
    owner_user_id = str(claims.get("user_id") or "")
    mission = MissionModel(
        title=payload.title,
        goal=payload.goal,
        category=payload.category,
        status=payload.status,
        assigned_agent=payload.assignedAgent,
        metadata_json={"owner_user_id": owner_user_id} if owner_user_id else {},
    )
    db.add(mission)
    await db.commit()
    await db.refresh(mission)

    for task_data in payload.tasks:
        task = MissionTaskModel(
            mission_id=mission.id,
            task_order=task_data.taskOrder,
            title=task_data.title,
            description=task_data.description,
            status=task_data.status,
            assigned_agent=task_data.assignedAgent,
            dependencies_json=task_data.dependencies,
        )
        db.add(task)

    await db.commit()
    await db.refresh(mission)

    stmt = select(MissionModel).where(MissionModel.id == mission.id)
    res = await db.execute(stmt)
    full_mission = res.scalar_one()
    return format_mission(full_mission)


@router.get("", response_model=List[dict])
async def list_missions(
    category: Optional[str] = Query(None),
    status_filter: Optional[str] = Query(None, alias="status"),
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("platform:read")),
):
    stmt = select(MissionModel)
    if category:
        stmt = stmt.where(MissionModel.category == category)
    if status_filter:
        stmt = stmt.where(MissionModel.status == status_filter)

    result = await db.execute(stmt)
    missions = result.scalars().all()
    if not _is_platform_admin(claims):
        caller_user_id = str(claims.get("user_id") or "")
        missions = [
            m for m in missions
            if isinstance(m.metadata_json, dict) and str(m.metadata_json.get("owner_user_id") or "") == caller_user_id
        ]
    return [format_mission(m) for m in missions]


@router.get("/{mission_id}", response_model=dict)
async def get_mission(
    mission_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("platform:read")),
):
    try:
        u_id = uuid.UUID(mission_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid mission ID UUID format.")

    stmt = select(MissionModel).where(MissionModel.id == u_id)
    result = await db.execute(stmt)
    mission = result.scalar_one_or_none()
    if not mission:
        raise HTTPException(status_code=404, detail=f"Mission {mission_id} not found.")
    _assert_mission_owner_or_admin(mission, claims)

    return format_mission(mission)


@router.post("/{mission_id}/pause", response_model=dict)
async def pause_mission(
    mission_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("platform:write")),
):
    try:
        u_id = uuid.UUID(mission_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid mission ID UUID format.")

    stmt = select(MissionModel).where(MissionModel.id == u_id)
    res = await db.execute(stmt)
    mission = res.scalar_one_or_none()
    if not mission:
        raise HTTPException(status_code=404, detail="Mission not found")
    _assert_mission_owner_or_admin(mission, claims)

    mission.status = "PAUSED"
    await db.commit()
    await db.refresh(mission)
    return format_mission(mission)


@router.post("/{mission_id}/resume", response_model=dict)
async def resume_mission(
    mission_id: str,
    payload: Optional[ResumeMissionSchema] = None,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("platform:write")),
):
    try:
        u_id = uuid.UUID(mission_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid mission ID UUID format.")

    stmt = select(MissionModel).where(MissionModel.id == u_id)
    res = await db.execute(stmt)
    mission = res.scalar_one_or_none()
    if not mission:
        raise HTTPException(status_code=404, detail="Mission not found")
    _assert_mission_owner_or_admin(mission, claims)

    # Block resumption while unresolved PENDING approval requests exist
    pending_stmt = (
        select(MissionApprovalModel)
        .where(MissionApprovalModel.mission_id == u_id, MissionApprovalModel.status == "PENDING")
        .order_by(MissionApprovalModel.created_at.desc())
    )
    pending_res = await db.execute(pending_stmt)
    pending_row = pending_res.scalars().first()
    if pending_row:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Mission has a pending approval request that must be approved via POST /approval before resuming.",
        )

    # Check if an APPROVED approval row requires server-authorized resumed execution
    approved_stmt = (
        select(MissionApprovalModel)
        .where(MissionApprovalModel.mission_id == u_id, MissionApprovalModel.status == "APPROVED")
        .order_by(MissionApprovalModel.created_at.desc())
    )
    approved_res = await db.execute(approved_stmt)
    approved_row = approved_res.scalars().first()

    meta = dict(mission.metadata_json) if isinstance(mission.metadata_json, dict) else {}
    token = (payload.approvalToken if payload else None) or meta.get("approved_approval_id")
    user_id = str(claims.get("user_id") or "")

    execution_result = None
    if approved_row and not meta.get("approval_resumed_completed"):
        if not token:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Resuming approved mission action requires a valid ServerApprovalManager approvalToken.",
            )
        target_details = dict(approved_row.target_details_json) if isinstance(approved_row.target_details_json, dict) else {}
        expected_approval_id = target_details.get("approval_id")
        if expected_approval_id and token != expected_approval_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Approval token does not match the approved request for this mission.",
            )
        from app.intelligence.unified_tool_registry import UnifiedToolRegistry
        exec_args = (payload.arguments if payload and payload.arguments is not None else {
            k: v for k, v in target_details.items() if k != "approval_id"
        })
        registry = UnifiedToolRegistry()
        if registry.get(approved_row.tool_name):
            tool_res = await registry.execute_tool(
                name=approved_row.tool_name,
                arguments=exec_args,
                approval_token=token,
                user_id=user_id,
            )
            execution_result = tool_res.to_dict()
            if not (tool_res.success and tool_res.verified):
                mission.status = "BLOCKED" if "Permission" in (tool_res.error or "") else "FAILED"
                await db.commit()
                await db.refresh(mission)
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN if "Permission" in (tool_res.error or "") else status.HTTP_400_BAD_REQUEST,
                    detail=tool_res.error or "Approved mission step execution failed.",
                )
            approved_row.status = "CONSUMED"
            meta["approval_resumed_completed"] = True
            meta.pop("approved_approval_id", None)
            mission.metadata_json = meta
            mission.status = "COMPLETED"
        else:
            ok, msg = approval_manager.validate_and_consume_approval(
                approval_token=token,
                tool_name=approved_row.tool_name,
                arguments=exec_args,
                user_id=user_id,
            )
            if not ok:
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=msg)
            approved_row.status = "CONSUMED"
            meta["approval_resumed_completed"] = True
            meta.pop("approved_approval_id", None)
            mission.metadata_json = meta
            mission.status = "COMPLETED"
    else:
        if str(mission.status or "").upper() in ("PENDING_APPROVAL", "WAITING_APPROVAL"):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Mission is awaiting approval and cannot transition to EXECUTING without a verified approval record.",
            )
        mission.status = "EXECUTING"

    await db.commit()
    await db.refresh(mission)
    out = format_mission(mission)
    if execution_result is not None:
        out["executionResult"] = execution_result
    return out


@router.post("/{mission_id}/cancel", response_model=dict)
async def cancel_mission(
    mission_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("platform:write")),
):
    try:
        u_id = uuid.UUID(mission_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid mission ID UUID format.")

    stmt = select(MissionModel).where(MissionModel.id == u_id)
    res = await db.execute(stmt)
    mission = res.scalar_one_or_none()
    if not mission:
        raise HTTPException(status_code=404, detail="Mission not found")
    _assert_mission_owner_or_admin(mission, claims)

    mission.status = "CANCELLED"
    await db.commit()
    await db.refresh(mission)
    return format_mission(mission)


@router.get("/{mission_id}/checkpoints", response_model=List[dict])
async def list_checkpoints(
    mission_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("platform:read")),
):
    try:
        u_id = uuid.UUID(mission_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid mission ID UUID format.")

    m_res = await db.execute(select(MissionModel).where(MissionModel.id == u_id))
    mission = m_res.scalar_one_or_none()
    if not mission:
        raise HTTPException(status_code=404, detail="Mission not found")
    _assert_mission_owner_or_admin(mission, claims)

    stmt = select(MissionCheckpointModel).where(MissionCheckpointModel.mission_id == u_id)
    res = await db.execute(stmt)
    checkpoints = res.scalars().all()
    return [format_checkpoint(c) for c in checkpoints]


@router.post("/{mission_id}/checkpoints", response_model=dict, status_code=status.HTTP_201_CREATED)
async def create_checkpoint(
    mission_id: str,
    payload: CheckpointCreateSchema,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("platform:write")),
):
    try:
        u_id = uuid.UUID(mission_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid mission ID UUID format.")

    m_res = await db.execute(select(MissionModel).where(MissionModel.id == u_id))
    mission = m_res.scalar_one_or_none()
    if not mission:
        raise HTTPException(status_code=404, detail="Mission not found")
    _assert_mission_owner_or_admin(mission, claims)

    cp = MissionCheckpointModel(
        mission_id=u_id,
        execution_id=payload.executionId,
        checkpoint_id=payload.checkpointId,
        status=payload.status,
        current_step=payload.currentStep,
        completed_steps_json=payload.completedSteps,
        pending_steps_json=payload.pendingSteps,
        retry_counters_json=payload.retryCounters,
        budget_state_json=payload.budgetState,
        approval_state_json=payload.approvalState,
        verification_results_json=payload.verificationResults,
        checkpoint_version=payload.checkpointVersion,
        is_safe_resumable=payload.isSafeResumable,
    )
    db.add(cp)
    await db.commit()
    await db.refresh(cp)
    return format_checkpoint(cp)


@router.get("/{mission_id}/execution-history", response_model=dict)
async def get_execution_history(
    mission_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("platform:read")),
):
    try:
        u_id = uuid.UUID(mission_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid mission ID UUID format.")

    m_res = await db.execute(select(MissionModel).where(MissionModel.id == u_id))
    mission = m_res.scalar_one_or_none()
    if not mission:
        raise HTTPException(status_code=404, detail="Mission not found")
    _assert_mission_owner_or_admin(mission, claims)

    cp_stmt = select(MissionCheckpointModel).where(MissionCheckpointModel.mission_id == u_id)
    cp_res = await db.execute(cp_stmt)
    cps = cp_res.scalars().all()

    rec_stmt = select(MissionRecoveryEventModel).where(MissionRecoveryEventModel.mission_id == u_id)
    rec_res = await db.execute(rec_stmt)
    recs = rec_res.scalars().all()

    return {
        "missionId": mission_id,
        "checkpointsCount": len(cps),
        "checkpoints": [format_checkpoint(c) for c in cps],
        "recoveryEvents": [
            {
                "id": str(r.id),
                "stepId": r.step_id,
                "strategyUsed": r.strategy_used,
                "retryCount": r.retry_count,
                "errorType": r.error_type,
                "outcomeStatus": r.outcome_status,
                "details": r.details_json,
                "createdAt": r.created_at.isoformat() if r.created_at else "",
            }
            for r in recs
        ],
    }


@router.get("/{mission_id}/approval", response_model=dict)
async def get_approval_request(
    mission_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("platform:read")),
):
    """Pure read-only inspection of the mission's latest pending (or latest) approval record."""
    try:
        u_id = uuid.UUID(mission_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid mission ID UUID format.")

    m_res = await db.execute(select(MissionModel).where(MissionModel.id == u_id))
    mission = m_res.scalar_one_or_none()
    if not mission:
        return {"missionId": mission_id, "hasPendingApproval": False}
    _assert_mission_owner_or_admin(mission, claims)

    pending_stmt = (
        select(MissionApprovalModel)
        .where(MissionApprovalModel.mission_id == u_id, MissionApprovalModel.status == "PENDING")
        .order_by(MissionApprovalModel.created_at.desc())
    )
    res = await db.execute(pending_stmt)
    approval = res.scalars().first()
    if not approval:
        latest_stmt = (
            select(MissionApprovalModel)
            .where(MissionApprovalModel.mission_id == u_id)
            .order_by(MissionApprovalModel.created_at.desc())
        )
        latest_res = await db.execute(latest_stmt)
        approval = latest_res.scalars().first()
    if not approval:
        return {"missionId": mission_id, "hasPendingApproval": False}

    target_details = dict(approval.target_details_json) if isinstance(approval.target_details_json, dict) else {}
    linked_approval_id = target_details.get("approval_id")

    return {
        "id": str(approval.id),
        "missionId": str(approval.mission_id),
        "stepId": approval.step_id,
        "toolName": approval.tool_name,
        "riskLevel": approval.risk_level,
        "targetDetails": approval.target_details_json,
        "reason": approval.reason,
        "status": approval.status,
        "approvalId": linked_approval_id,
        "hasPendingApproval": approval.status == "PENDING",
    }


@router.post("/{mission_id}/approval/prepare", response_model=dict)
async def prepare_approval_request(
    mission_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("platform:write")),
):
    """Explicit POST endpoint to bind a MissionApprovalModel PENDING row to ServerApprovalManager owned by mission owner."""
    try:
        u_id = uuid.UUID(mission_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid mission ID UUID format.")

    mission_res = await db.execute(select(MissionModel).where(MissionModel.id == u_id))
    mission = mission_res.scalar_one_or_none()
    if not mission:
        raise HTTPException(status_code=404, detail="Mission not found")
    owner_user_id = _assert_mission_owner_or_admin(mission, claims)

    stmt = (
        select(MissionApprovalModel)
        .where(MissionApprovalModel.mission_id == u_id, MissionApprovalModel.status == "PENDING")
        .order_by(MissionApprovalModel.created_at.desc())
    )
    res = await db.execute(stmt)
    approval = res.scalars().first()
    if not approval:
        raise HTTPException(status_code=404, detail="No pending approval request found for mission")

    target_details = dict(approval.target_details_json) if isinstance(approval.target_details_json, dict) else {}
    linked_approval_id = target_details.get("approval_id")
    existing = approval_manager.get_approval(linked_approval_id) if linked_approval_id else None

    if not existing or existing.is_expired():
        sanitized_args = {k: v for k, v in target_details.items() if k != "approval_id"}
        pending_rec = approval_manager.create_pending_approval(
            tool_name=approval.tool_name,
            arguments=sanitized_args,
            action_description=f"[mission:{mission_id}] {approval.reason}",
            user_id=owner_user_id,
        )
        linked_approval_id = pending_rec.approval_id
        approval.target_details_json = {**sanitized_args, "approval_id": linked_approval_id}
        await db.commit()

    return {
        "missionId": mission_id,
        "approvalId": linked_approval_id,
        "ownerUserId": owner_user_id,
        "status": approval.status,
    }


@router.post("/{mission_id}/approval", response_model=dict)
async def respond_approval(
    mission_id: str,
    payload: ApprovalActionSchema,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("platform:write")),
):
    try:
        u_id = uuid.UUID(mission_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid mission ID UUID format.")

    mission_stmt = select(MissionModel).where(MissionModel.id == u_id)
    m_res = await db.execute(mission_stmt)
    mission = m_res.scalar_one_or_none()
    if not mission:
        raise HTTPException(status_code=404, detail="Mission not found")
    _assert_mission_owner_or_admin(mission, claims)

    stmt = (
        select(MissionApprovalModel)
        .where(MissionApprovalModel.mission_id == u_id, MissionApprovalModel.status == "PENDING")
        .order_by(MissionApprovalModel.created_at.desc())
    )
    res = await db.execute(stmt)
    pending_rows = res.scalars().all()
    if not pending_rows:
        raise HTTPException(status_code=404, detail="No pending approval request found for mission")

    approval = next(
        (
            row for row in pending_rows
            if isinstance(row.target_details_json, dict) and row.target_details_json.get("approval_id") == payload.approvalId
        ),
        None,
    )
    if not approval:
        raise HTTPException(
            status_code=400,
            detail="Provided approvalId does not match any active pending ServerApprovalManager record for this mission.",
        )

    rec = approval_manager.get_approval(payload.approvalId)
    if not rec or rec.tool_name != approval.tool_name:
        raise HTTPException(
            status_code=400,
            detail="ServerApprovalManager record is invalid or does not match the mission approval tool.",
        )

    user_id = str(claims.get("user_id") or "")
    is_admin = _is_platform_admin(claims)

    if payload.decision == "APPROVE":
        ok, msg = approval_manager.approve(payload.approvalId, user_id=user_id, is_admin=is_admin)
        if not ok:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN if "denied" in msg.lower() else status.HTTP_400_BAD_REQUEST,
                detail=msg,
            )
        approval.status = "APPROVED"
    else:
        ok, msg = approval_manager.reject(payload.approvalId, user_id=user_id, is_admin=is_admin)
        if not ok:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN if "denied" in msg.lower() else status.HTTP_400_BAD_REQUEST,
                detail=msg,
            )
        approval.status = "REJECTED"

    approval.authorized_by = user_id
    await db.commit()

    # Record decision state only; mission is marked APPROVED (not EXECUTING/running)
    # until explicitly resumed through POST /missions/{id}/resume with the approval token.
    meta = dict(mission.metadata_json) if isinstance(mission.metadata_json, dict) else {}
    if payload.decision == "APPROVE":
        meta["approved_approval_id"] = payload.approvalId
        meta["approval_resumed_completed"] = False
        mission.metadata_json = meta
        mission.status = "APPROVED"
    else:
        meta.pop("approved_approval_id", None)
        mission.metadata_json = meta
        mission.status = "CANCELLED"
    await db.commit()

    return {
        "message": msg,
        "decision": payload.decision,
        "approvalId": payload.approvalId,
        "approvalStatus": approval.status,
        "missionStatus": mission.status if mission else None,
        "approvalToken": payload.approvalId if payload.decision == "APPROVE" else None,
    }


@router.delete("/{mission_id}", status_code=status.HTTP_200_OK)
async def delete_mission(
    mission_id: str,
    db: AsyncSession = Depends(get_db),
    claims: dict = Depends(PermissionChecker("platform:write")),
):
    try:
        u_id = uuid.UUID(mission_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid mission ID UUID format.")

    stmt = select(MissionModel).where(MissionModel.id == u_id)
    result = await db.execute(stmt)
    mission = result.scalar_one_or_none()
    if not mission:
        raise HTTPException(status_code=404, detail=f"Mission {mission_id} not found.")
    _assert_mission_owner_or_admin(mission, claims)

    await db.delete(mission)
    await db.commit()
    return {"message": f"Mission {mission_id} successfully deleted."}
